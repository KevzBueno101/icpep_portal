from types import SimpleNamespace

from django.contrib.auth import get_user_model
from django.test import RequestFactory, SimpleTestCase, override_settings
from django.utils.encoding import force_bytes
from django.utils.http import urlsafe_base64_encode
from rest_framework.test import APITestCase

from authentication.models import FailedLoginAttempt, LoginEvent
from authentication.utils import build_password_reset_url
from config.urlutils import clean_origin_url

User = get_user_model()


class PasswordResetLinkTests(SimpleTestCase):
    @override_settings(FRONTEND_URL='https://portal.example.com/')
    def test_build_password_reset_url_normalizes_trailing_slash(self):
        user = SimpleNamespace(pk=42)
        expected_uid = urlsafe_base64_encode(force_bytes(user.pk))

        reset_url = build_password_reset_url(user, 'test-token')

        self.assertEqual(
            reset_url,
            f'https://portal.example.com/reset-password/{expected_uid}/test-token',
        )
        self.assertNotIn('//reset-password/', reset_url)

    @override_settings(FRONTEND_URL='https://icpep-catsu.vercel.app,+https//icpep-portal-test.vercel.app')
    def test_build_password_reset_url_ignores_malformed_frontend_url(self):
        request = RequestFactory().get(
            '/api/auth/forgot-password/',
            HTTP_ORIGIN='https://icpep-catsu.vercel.app',
        )
        user = SimpleNamespace(pk=9)
        expected_uid = urlsafe_base64_encode(force_bytes(user.pk))

        reset_url = build_password_reset_url(user, 'fallback-token', request=request)

        self.assertEqual(
            reset_url,
            f'https://icpep-catsu.vercel.app/reset-password/{expected_uid}/fallback-token',
        )
        self.assertNotIn(',+https', reset_url)
        self.assertNotIn('icpep-portal-test', reset_url)

    def test_clean_origin_url_rejects_chrome_omnibox_artifact(self):
        self.assertEqual(
            clean_origin_url('https://icpep-catsu.vercel.app,+https//icpep-portal-test.vercel.app'),
            '',
        )

    def test_clean_origin_url_accepts_valid_urls(self):
        self.assertEqual(
            clean_origin_url('https://icpep-catsu.vercel.app/'),
            'https://icpep-catsu.vercel.app',
        )
        self.assertEqual(
            clean_origin_url('http://localhost:5173'),
            'http://localhost:5173',
        )
        self.assertEqual(clean_origin_url('not a url'), '')
        self.assertEqual(clean_origin_url(''), '')

    @override_settings(FRONTEND_URL='')
    def test_build_password_reset_url_uses_request_origin_when_frontend_url_is_missing(self):
        request = RequestFactory().get('/api/auth/forgot-password/', HTTP_ORIGIN='https://portal.example.com')
        user = SimpleNamespace(pk=7)
        expected_uid = urlsafe_base64_encode(force_bytes(user.pk))

        reset_url = build_password_reset_url(user, 'fallback-token', request=request)

        self.assertEqual(
            reset_url,
            f'https://portal.example.com/reset-password/{expected_uid}/fallback-token',
        )

    @override_settings(FRONTEND_URL='')
    def test_build_password_reset_url_uses_local_fallback_when_frontend_url_is_missing(self):
        user = SimpleNamespace(pk=7)
        expected_uid = urlsafe_base64_encode(force_bytes(user.pk))

        reset_url = build_password_reset_url(user, 'fallback-token')

        self.assertEqual(
            reset_url,
            f'http://localhost:5173/reset-password/{expected_uid}/fallback-token',
        )


class AdminRegistrationTests(APITestCase):
    def test_admin_registration_creates_pending_account(self):
        response = self.client.post('/api/auth/admin-register/', {
            'email': 'new-admin@example.com',
            'username': 'newadmin',
            'password': 'Password123',
            'confirm_password': 'Password123',
            'first_name': 'New',
            'last_name': 'Admin',
            'sex': 'MALE',
            'position': 'Treasurer',
            'department': 'Finance',
            'academic_year': '2025-2026',
            'admin_note': 'Needs approval',
        }, format='json')

        self.assertEqual(response.status_code, 201)
        self.assertTrue(User.objects.filter(email='new-admin@example.com').exists())
        user = User.objects.get(email='new-admin@example.com')
        self.assertEqual(user.registration_status, 'PENDING')
        self.assertFalse(user.is_active)
        self.assertEqual(user.requested_position, 'Treasurer')

    def test_admin_registration_username_optional_and_auto_generated(self):
        response = self.client.post('/api/auth/admin-register/', {
            'email': 'auto-admin@example.com',
            'password': 'Password123',
            'confirm_password': 'Password123',
            'first_name': 'Auto',
            'last_name': 'Admin',
            'sex': 'FEMALE',
            'position': 'Secretary',
            'department': 'Docs',
            'academic_year': '2025-2026',
        }, format='json')

        self.assertEqual(response.status_code, 201)
        user = User.objects.get(email='auto-admin@example.com')
        self.assertEqual(user.username, 'auto-admin')

    def test_pending_admin_login_is_rejected(self):
        user = User.objects.create_user(
            email='pending@example.com',
            username='pendingadmin',
            password='Password123',
            role='ADMIN',
            registration_status='PENDING',
            is_active=False,
        )

        response = self.client.post('/api/auth/admin-login/', {
            'email': user.email,
            'password': 'Password123',
        }, format='json')

        self.assertEqual(response.status_code, 401)
        self.assertIn('pending approval', str(response.data).lower())


class LoginRateLimitTests(APITestCase):
    def _make_admin(self, **kwargs):
        fields = {
            'email': 'president@example.com',
            'username': 'president',
            'password': 'Password123',
            'role': 'ADMIN',
            'position': 'President',
            'registration_status': 'APPROVED',
            'is_active': True,
        }
        fields.update(kwargs)
        return User.objects.create_user(**fields)

    def _make_member(self, **kwargs):
        fields = {
            'email': 'member@example.com',
            'username': 'member',
            'password': 'Password123',
            'role': 'OFFICER',
            'registration_status': 'APPROVED',
            'is_active': True,
        }
        fields.update(kwargs)
        return User.objects.create_user(**fields)

    def test_failed_admin_login_records_attempt(self):
        self._make_admin()
        for _ in range(3):
            self.client.post('/api/auth/admin-login/', {
                'email': 'president@example.com',
                'password': 'WrongPass123',
            }, format='json')

        self.assertEqual(
            FailedLoginAttempt.objects.filter(email__iexact='president@example.com').count(),
            3,
        )

    def test_successful_admin_login_clears_failure_counter(self):
        self._make_admin()
        for _ in range(3):
            self.client.post('/api/auth/admin-login/', {
                'email': 'president@example.com',
                'password': 'WrongPass123',
            }, format='json')
        self.assertEqual(
            FailedLoginAttempt.objects.filter(email__iexact='president@example.com').count(),
            3,
        )

        response = self.client.post('/api/auth/admin-login/', {
            'email': 'president@example.com',
            'password': 'Password123',
        }, format='json')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            FailedLoginAttempt.objects.filter(email__iexact='president@example.com').count(),
            0,
        )

    def test_successful_logins_do_not_consume_the_ip_budget(self):
        self._make_admin()
        for _ in range(6):
            response = self.client.post('/api/auth/admin-login/', {
                'email': 'president@example.com',
                'password': 'Password123',
            }, format='json')
            self.assertEqual(response.status_code, 200)

    def test_ten_failed_admin_logins_do_not_block_the_eleventh(self):
        self._make_admin()
        for _ in range(10):
            self.client.post('/api/auth/admin-login/', {
                'email': 'president@example.com',
                'password': 'WrongPass123',
            }, format='json')

        response = self.client.post('/api/auth/admin-login/', {
            'email': 'president@example.com',
            'password': 'Password123',
        }, format='json')

        self.assertEqual(response.status_code, 200)

    def test_eleven_failed_admin_logins_block_the_twelfth_even_with_right_password(self):
        self._make_admin()
        for _ in range(11):
            self.client.post('/api/auth/admin-login/', {
                'email': 'president@example.com',
                'password': 'WrongPass123',
            }, format='json')

        response = self.client.post('/api/auth/admin-login/', {
            'email': 'president@example.com',
            'password': 'Password123',
        }, format='json')

        self.assertEqual(response.status_code, 429)
        self.assertIn('15 minutes', str(response.data.get('detail', '')))

    def test_ten_failed_member_logins_do_not_block_the_eleventh(self):
        self._make_member()
        for _ in range(10):
            self.client.post('/api/auth/login/', {
                'email': 'member@example.com',
                'password': 'WrongPass123',
            }, format='json')

        response = self.client.post('/api/auth/login/', {
            'email': 'member@example.com',
            'password': 'Password123',
        }, format='json')

        self.assertEqual(response.status_code, 200)

    def test_failed_member_login_records_and_successful_login_clears(self):
        self._make_member()
        for _ in range(2):
            self.client.post('/api/auth/login/', {
                'email': 'member@example.com',
                'password': 'WrongPass123',
            }, format='json')
        self.assertEqual(
            FailedLoginAttempt.objects.filter(email__iexact='member@example.com').count(),
            2,
        )

        response = self.client.post('/api/auth/login/', {
            'email': 'member@example.com',
            'password': 'Password123',
        }, format='json')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            FailedLoginAttempt.objects.filter(email__iexact='member@example.com').count(),
            0,
        )


class LoginEventTests(APITestCase):
    def _make_member(self, **kwargs):
        fields = {
            'email': 'member@example.com',
            'username': 'member',
            'password': 'Password123',
            'role': 'OFFICER',
            'registration_status': 'APPROVED',
            'is_active': True,
        }
        fields.update(kwargs)
        return User.objects.create_user(**fields)

    def _make_admin(self):
        return User.objects.create_user(
            email='president@example.com',
            username='president',
            password='Password123',
            role='ADMIN',
            position='President',
            registration_status='APPROVED',
            is_active=True,
        )

    def test_successful_member_login_records_event(self):
        member = self._make_member()

        response = self.client.post('/api/auth/login/', {
            'email': 'member@example.com',
            'password': 'Password123',
        }, format='json')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(LoginEvent.objects.filter(user=member).count(), 1)

    def test_repeated_member_logins_record_each_event(self):
        self._make_member()
        for _ in range(2):
            response = self.client.post('/api/auth/login/', {
                'email': 'member@example.com',
                'password': 'Password123',
            }, format='json')
            self.assertEqual(response.status_code, 200)

        self.assertEqual(LoginEvent.objects.count(), 2)

    def test_failed_member_login_does_not_record_event(self):
        self._make_member()
        response = self.client.post('/api/auth/login/', {
            'email': 'member@example.com',
            'password': 'WrongPass123',
        }, format='json')

        self.assertEqual(response.status_code, 400)
        self.assertEqual(LoginEvent.objects.count(), 0)

    def test_admin_login_records_event(self):
        self._make_admin()
        response = self.client.post('/api/auth/admin-login/', {
            'email': 'president@example.com',
            'password': 'Password123',
        }, format='json')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(LoginEvent.objects.count(), 1)

    def test_admin_login_writes_audit_log(self):
        from audit_logs.models import AuditLog

        admin = self._make_admin()
        response = self.client.post('/api/auth/admin-login/', {
            'email': 'president@example.com',
            'password': 'Password123',
        }, format='json')

        self.assertEqual(response.status_code, 200)
        log = AuditLog.objects.get(action_type=AuditLog.ActionType.ADMIN_LOGIN)
        self.assertEqual(log.admin_user, admin)
        self.assertEqual(log.entity_type, AuditLog.EntityType.USER)
        self.assertEqual(log.entity_id, admin.id)
        self.assertEqual(log.details.get('position'), 'President')

    def test_failed_admin_login_writes_no_audit_log(self):
        from audit_logs.models import AuditLog

        self._make_admin()
        response = self.client.post('/api/auth/admin-login/', {
            'email': 'president@example.com',
            'password': 'WrongPass123',
        }, format='json')

        self.assertEqual(response.status_code, 401)
        self.assertEqual(
            AuditLog.objects.filter(
                action_type=AuditLog.ActionType.ADMIN_LOGIN
            ).count(),
            0,
        )


class LoginWithEmailOrUsernameTests(APITestCase):
    def _make_member(self, **kwargs):
        fields = {
            'email': 'member@example.com',
            'username': 'member',
            'password': 'Password123',
            'role': 'OFFICER',
            'registration_status': 'APPROVED',
            'is_active': True,
        }
        fields.update(kwargs)
        return User.objects.create_user(**fields)

    def _make_admin(self, **kwargs):
        fields = {
            'email': 'president@example.com',
            'username': 'president',
            'password': 'Password123',
            'role': 'ADMIN',
            'position': 'President',
            'registration_status': 'APPROVED',
            'is_active': True,
        }
        fields.update(kwargs)
        return User.objects.create_user(**fields)

    def test_member_can_login_with_username(self):
        self._make_member()
        response = self.client.post('/api/auth/login/', {
            'email': 'member',
            'password': 'Password123',
        }, format='json')

        self.assertEqual(response.status_code, 200)
        self.assertIn('access', response.data)
        self.assertEqual(LoginEvent.objects.count(), 1)

    def test_member_can_still_login_with_email(self):
        self._make_member()
        response = self.client.post('/api/auth/login/', {
            'email': 'member@example.com',
            'password': 'Password123',
        }, format='json')

        self.assertEqual(response.status_code, 200)
        self.assertIn('access', response.data)

    def test_member_username_login_is_case_insensitive(self):
        self._make_member()
        response = self.client.post('/api/auth/login/', {
            'email': 'MeMbEr',
            'password': 'Password123',
        }, format='json')

        self.assertEqual(response.status_code, 200)

    def test_member_login_unknown_identifier_reports_account_not_found(self):
        response = self.client.post('/api/auth/login/', {
            'email': 'does-not-exist',
            'password': 'Password123',
        }, format='json')

        self.assertEqual(response.status_code, 400)
        self.assertIn('account not found', str(response.data).lower())

    def test_member_login_wrong_password_via_username(self):
        self._make_member()
        response = self.client.post('/api/auth/login/', {
            'email': 'member',
            'password': 'WrongPass123',
        }, format='json')

        self.assertEqual(response.status_code, 400)
        self.assertIn('incorrect password', str(response.data).lower())

    def test_admin_can_login_with_username(self):
        self._make_admin()
        response = self.client.post('/api/auth/admin-login/', {
            'email': 'president',
            'password': 'Password123',
        }, format='json')

        self.assertEqual(response.status_code, 200)
        self.assertIn('access', response.data.get('tokens', {}))

    def test_admin_can_still_login_with_email(self):
        self._make_admin()
        response = self.client.post('/api/auth/admin-login/', {
            'email': 'president@example.com',
            'password': 'Password123',
        }, format='json')

        self.assertEqual(response.status_code, 200)
        self.assertIn('tokens', response.data)

    def test_admin_login_unknown_identifier(self):
        response = self.client.post('/api/auth/admin-login/', {
            'email': 'nobody-here',
            'password': 'Password123',
        }, format='json')

        self.assertEqual(response.status_code, 401)
        self.assertIn('account not found', str(response.data).lower())

    def test_admin_cannot_use_member_login_via_username(self):
        self._make_admin()
        response = self.client.post('/api/auth/login/', {
            'email': 'president',
            'password': 'Password123',
        }, format='json')

        self.assertEqual(response.status_code, 400)
        self.assertIn('admin portal', str(response.data).lower())

    def test_failure_counter_is_shared_between_email_and_username(self):
        self._make_member()

        self.client.post('/api/auth/login/', {
            'email': 'member',
            'password': 'WrongPass123',
        }, format='json')
        self.client.post('/api/auth/login/', {
            'email': 'member@example.com',
            'password': 'WrongPass123',
        }, format='json')

        self.assertEqual(
            FailedLoginAttempt.objects.filter(email__iexact='member@example.com').count(),
            2,
        )

        response = self.client.post('/api/auth/login/', {
            'email': 'member',
            'password': 'Password123',
        }, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            FailedLoginAttempt.objects.filter(email__iexact='member@example.com').count(),
            0,
        )
