from datetime import UTC, date, datetime, time, timedelta

from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework.test import APITestCase

from authentication.models import LoginEvent
from members.models import MemberProfile, PaymentTransaction
from members.views import generate_ref_number

User = get_user_model()


def _make_user(email, **kwargs):
    defaults = {
        'username': email.split('@')[0],
        'password': 'Password123',
        'role': 'MEMBER',
        'position': '',
    }
    defaults.update(kwargs)
    return User.objects.create_user(email=email, **defaults)


class MemberStatsTests(APITestCase):
    def setUp(self):
        self.admin = _make_user('admin@example.com', role='ADMIN', position='PRESIDENT')
        self.client.force_authenticate(self.admin)

    def _profile(self, user, status, created_on):
        profile = MemberProfile.objects.create(
            user=user,
            first_name='Test',
            last_name='User',
            student_number=user.email.split('@')[0] + 'SN',
            course='BSCS',
            year_level='1',
            section='A',
            contact_number='09170000000',
            membership_status=status,
        )
        aware = timezone.make_aware(datetime.combine(created_on, time.min), UTC)
        MemberProfile.objects.filter(pk=profile.pk).update(created_at=aware)
        profile.refresh_from_db()
        return profile

    def test_requires_admin(self):
        self.client.force_authenticate(None)
        res = self.client.get('/api/members/stats/')
        self.assertEqual(res.status_code, 401)

        member = _make_user('member@example.com')
        self.client.force_authenticate(member)
        res = self.client.get('/api/members/stats/')
        self.assertEqual(res.status_code, 403)

    def test_empty_database(self):
        res = self.client.get('/api/members/stats/')
        self.assertEqual(res.status_code, 200)

        self.assertEqual(res.data['total'], 0)
        self.assertEqual(res.data['status_counts'], {
            'PENDING': 0,
            'APPROVED': 0,
            'REJECTED': 0,
            'EXPIRED': 0,
        })
        self.assertEqual(res.data['monthly_growth'], [])

    def test_status_counts_and_total(self):
        m1 = _make_user('m1@example.com')
        m2 = _make_user('m2@example.com')
        m3 = _make_user('m3@example.com')
        m4 = _make_user('m4@example.com')
        self._profile(m1, MemberProfile.Status.APPROVED, date(2025, 1, 10))
        self._profile(m2, MemberProfile.Status.APPROVED, date(2025, 2, 10))
        self._profile(m3, MemberProfile.Status.PENDING, date(2025, 2, 15))
        self._profile(m4, MemberProfile.Status.REJECTED, date(2025, 3, 5))

        res = self.client.get('/api/members/stats/')

        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data['total'], 4)
        self.assertEqual(res.data['status_counts']['APPROVED'], 2)
        self.assertEqual(res.data['status_counts']['PENDING'], 1)
        self.assertEqual(res.data['status_counts']['REJECTED'], 1)
        self.assertEqual(res.data['status_counts']['EXPIRED'], 0)

    def test_monthly_growth_is_chronological_and_zero_filled(self):
        m1 = _make_user('m1@example.com')
        m2 = _make_user('m2@example.com')
        self._profile(m1, MemberProfile.Status.APPROVED, date(2025, 1, 15))
        self._profile(m2, MemberProfile.Status.PENDING, date(2025, 3, 10))

        res = self.client.get('/api/members/stats/')

        months = res.data['monthly_growth']
        self.assertEqual(months[0]['month'], '2025-01')
        self.assertEqual(months[1]['month'], '2025-02')
        self.assertEqual(months[2]['month'], '2025-03')
        self.assertEqual([m['count'] for m in months[:3]], [1, 0, 1])
        self.assertEqual(months[-1]['month'], date.today().replace(day=1).strftime('%Y-%m'))

    def _login_event(self, user, on_date):
        event = LoginEvent.objects.create(user=user)
        aware = timezone.make_aware(datetime.combine(on_date, time.min), UTC)
        LoginEvent.objects.filter(pk=event.pk).update(created_at=aware)
        return event

    def test_login_daily_is_thirty_days_zero_filled_and_chronological(self):
        res = self.client.get('/api/members/stats/')

        daily = res.data['login_daily']
        self.assertEqual(len(daily), 30)
        self.assertEqual(daily[-1]['date'], timezone.localdate().isoformat())
        self.assertEqual(
            daily[0]['date'],
            (timezone.localdate() - timedelta(days=29)).isoformat(),
        )
        self.assertTrue(all(row['count'] == 0 for row in daily))

        expected_dates = [
            (timezone.localdate() - timedelta(days=29 - i)).isoformat()
            for i in range(30)
        ]
        self.assertEqual([row['date'] for row in daily], expected_dates)

    def test_login_daily_counts_distinct_users_per_day(self):
        today = timezone.localdate()
        m1 = _make_user('m1@example.com')
        m2 = _make_user('m2@example.com')

        # Same member logging in twice in one day counts once.
        self._login_event(m1, today)
        self._login_event(m1, today)
        self._login_event(m2, today)

        res = self.client.get('/api/members/stats/')

        daily = res.data['login_daily']
        self.assertEqual(daily[-1]['count'], 2)

    def test_login_daily_counts_only_members(self):
        today = timezone.localdate()
        member = _make_user('member-login@example.com')
        officer = _make_user('officer-login@example.com', role='OFFICER')
        other_admin = _make_user('admin-login@example.com', role='ADMIN')

        self._login_event(member, today)
        self._login_event(officer, today)
        self._login_event(other_admin, today)

        res = self.client.get('/api/members/stats/')

        daily = res.data['login_daily']
        self.assertEqual(daily[-1]['count'], 1)

    def test_login_daily_excludes_events_outside_the_window(self):
        today = timezone.localdate()
        m1 = _make_user('m1@example.com')
        self._login_event(m1, today - timedelta(days=29))
        self._login_event(m1, today - timedelta(days=30))

        res = self.client.get('/api/members/stats/')

        daily = res.data['login_daily']
        self.assertEqual(daily[0]['count'], 1)
        self.assertEqual(sum(row['count'] for row in daily), 1)


class MemberProfileUpdateTests(APITestCase):
    def setUp(self):
        self.member = _make_user('member@example.com')
        self.profile = MemberProfile.objects.create(
            user=self.member,
            first_name='Juan',
            last_name='Dela Cruz',
            student_number='2023-0001',
            course='BSCS',
            year_level='1',
            section='A',
            contact_number='09171234567',
        )
        self.client.force_authenticate(self.member)

    def test_retrieve_exposes_username(self):
        resp = self.client.get(f'/api/members/{self.profile.id}/')
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data['username'], 'member')

    def test_member_can_change_username(self):
        resp = self.client.patch(
            f'/api/members/{self.profile.id}/', {'username': 'juan.dc'}, format='json'
        )
        self.assertEqual(resp.status_code, 200, resp.data)
        self.member.refresh_from_db()
        self.assertEqual(self.member.username, 'juan.dc')

    def test_partial_update_without_username_keeps_username(self):
        resp = self.client.patch(
            f'/api/members/{self.profile.id}/', {'first_name': 'John'}, format='json'
        )
        self.assertEqual(resp.status_code, 200, resp.data)
        self.member.refresh_from_db()
        self.profile.refresh_from_db()
        self.assertEqual(self.member.username, 'member')
        self.assertEqual(self.profile.first_name, 'John')

    def test_duplicate_username_rejected(self):
        _make_user('other@example.com', username='taken')
        resp = self.client.patch(
            f'/api/members/{self.profile.id}/', {'username': 'taken'}, format='json'
        )
        self.assertEqual(resp.status_code, 400)
        self.member.refresh_from_db()
        self.assertEqual(self.member.username, 'member')

    def test_blank_username_rejected(self):
        resp = self.client.patch(
            f'/api/members/{self.profile.id}/', {'username': ''}, format='json'
        )
        self.assertEqual(resp.status_code, 400)


class ReceiptNumberTests(APITestCase):
    def test_first_reference_number_starts_at_1152(self):
        self.assertEqual(
            generate_ref_number(),
            f"ICPEP-{date.today().year}-1152",
        )

    def test_reference_number_continues_from_last_transaction(self):
        owner = _make_user('receipt@example.com')
        profile = MemberProfile.objects.create(
            user=owner,
            first_name='Receipt',
            last_name='Owner',
            student_number='RECEIPT-1',
            course='BSCS',
            year_level='1',
            section='A',
            contact_number='09170000000',
        )
        prefix = f"ICPEP-{date.today().year}-"
        PaymentTransaction.objects.create(
            member=profile,
            transaction_type=PaymentTransaction.Type.REGISTRATION,
            payment_method=PaymentTransaction.PaymentMethod.GCASH,
            status=PaymentTransaction.Status.VERIFIED,
            reference_number=f'{prefix}1160',
        )
        self.assertEqual(generate_ref_number(), f'{prefix}1161')


class MemberHardDeleteTests(APITestCase):
    def setUp(self):
        self.admin = _make_user('admin@example.com', role='ADMIN', position='PRESIDENT')
        self.client.force_authenticate(self.admin)
        self.member = _make_user('deleted@example.com')
        self.profile = MemberProfile.objects.create(
            user=self.member,
            first_name='Deleted',
            last_name='Member',
            student_number='DELETED-1',
            course='BSCS',
            year_level='1',
            section='A',
            contact_number='09170000000',
        )

    def test_admin_delete_removes_user_and_login_reports_account_not_found(self):
        resp = self.client.delete(f'/api/members/{self.profile.id}/')
        self.assertEqual(resp.status_code, 204, resp.data)
        self.assertFalse(MemberProfile.objects.filter(pk=self.profile.pk).exists())
        self.assertFalse(User.objects.filter(pk=self.member.pk).exists())

        self.client.force_authenticate(None)
        login = self.client.post('/api/auth/login/', {
            'email': 'deleted@example.com',
            'password': 'Password123',
        }, format='json')
        self.assertEqual(login.status_code, 400)
        self.assertIn('account not found', str(login.data).lower())


class RestrictedAdminMemberAccessTests(APITestCase):
    """RESTRICTED admins must not be able to read member data at all."""

    def setUp(self):
        self.member_user = _make_user('member@example.com')
        self.profile = MemberProfile.objects.create(
            user=self.member_user,
            first_name='Visible',
            last_name='Member',
            student_number='VISIBLE-1',
            course='BSCS',
            year_level='1',
            section='A',
            contact_number='09170000000',
        )

    def _admin(self, email, access_level):
        return _make_user(email, role='ADMIN', position='TREASURER', access_level=access_level)

    def test_restricted_admin_sees_no_members_in_list(self):
        self.client.force_authenticate(self._admin('restricted@example.com', 'RESTRICTED'))
        res = self.client.get('/api/members/')
        self.assertEqual(res.status_code, 200)
        results = res.data.get('results', res.data)
        self.assertEqual(results, [])

    def test_restricted_admin_cannot_retrieve_member_detail(self):
        self.client.force_authenticate(self._admin('restricted@example.com', 'RESTRICTED'))
        res = self.client.get(f'/api/members/{self.profile.id}/')
        self.assertEqual(res.status_code, 403)

    def test_membership_admin_can_read_member_data(self):
        self.client.force_authenticate(self._admin('membership@example.com', 'MEMBERSHIP'))
        res = self.client.get('/api/members/')
        self.assertEqual(res.status_code, 200)
        results = res.data.get('results', res.data)
        self.assertTrue(any(row['id'] == self.profile.id for row in results))

        res = self.client.get(f'/api/members/{self.profile.id}/')
        self.assertEqual(res.status_code, 200)

    def test_full_control_admin_can_read_member_data(self):
        self.client.force_authenticate(self._admin('full@example.com', 'FULL_CONTROL'))
        res = self.client.get('/api/members/')
        self.assertEqual(res.status_code, 200)
        results = res.data.get('results', res.data)
        self.assertTrue(any(row['id'] == self.profile.id for row in results))

        res = self.client.get(f'/api/members/{self.profile.id}/')
        self.assertEqual(res.status_code, 200)

    def test_member_can_still_read_own_profile(self):
        self.client.force_authenticate(self.member_user)
        res = self.client.get(f'/api/members/{self.profile.id}/')
        self.assertEqual(res.status_code, 200)
