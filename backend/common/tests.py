from datetime import timedelta
from io import StringIO
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.management import call_command
from django.http import JsonResponse
from django.test import RequestFactory, SimpleTestCase, TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APITestCase

from common.middleware import IdempotencyMiddleware
from common.models import IdempotencyKey
from common.throttles import PublicStatsAnonThrottle
from members.models import MemberProfile

User = get_user_model()


class CheckBrevoCommandTests(SimpleTestCase):
    @override_settings(BREVO_API_KEY='', DEFAULT_FROM_EMAIL='')
    def test_warns_when_api_key_missing(self):
        out, err = StringIO(), StringIO()
        call_command('check_brevo', stdout=out, stderr=err)
        self.assertIn('BREVO_API_KEY is not set', err.getvalue())
        self.assertNotIn('Sending a real test', out.getvalue())

    @override_settings(BREVO_API_KEY='xkeysib-test-key', DEFAULT_FROM_EMAIL='noreply@icpepcatsu.app')
    @patch('common.management.commands.check_brevo.requests.get')
    def test_reports_success_on_200(self, mock_get):
        mock_get.return_value.status_code = 200
        mock_get.return_value.json.return_value = {'firstName': 'Test', 'emailCredits': 300}

        out, err = StringIO(), StringIO()
        call_command('check_brevo', stdout=out, stderr=err)

        self.assertNotIn('ERROR', err.getvalue())
        self.assertIn('OK', out.getvalue())

    @override_settings(BREVO_API_KEY='xkeysib-test-key', DEFAULT_FROM_EMAIL='noreply@icpepcatsu.app')
    @patch('common.management.commands.check_brevo.requests.get')
    def test_reports_key_not_found_on_401(self, mock_get):
        mock_get.return_value.status_code = 401
        mock_get.return_value.text = '{"message":"Key not found","code":"unauthorized"}'

        out, err = StringIO(), StringIO()
        call_command('check_brevo', stdout=out, stderr=err)

        self.assertIn('Brevo rejected the key', err.getvalue())
        self.assertIn('different Brevo account', err.getvalue())

    @override_settings(BREVO_API_KEY='xkeysib-test-key', DEFAULT_FROM_EMAIL='noreply@icpepcatsu.app')
    @patch('common.management.commands.check_brevo.requests.get')
    def test_reports_ip_whitelist_cause_on_401(self, mock_get):
        mock_get.return_value.status_code = 401
        mock_get.return_value.text = '{"message":"unrecognised IP address","code":"unauthorized"}'

        out, err = StringIO(), StringIO()
        call_command('check_brevo', stdout=out, stderr=err)

        self.assertIn('Authorised IPs is enabled', err.getvalue())
        self.assertIn('authorised_ips', err.getvalue())


class PublicStatsTests(APITestCase):
    url = '/api/public/stats/'

    def setUp(self):
        cache.clear()

    def _user(self, email, **kwargs):
        defaults = {
            'username': email.split('@')[0],
            'password': 'Password123',
            'role': 'MEMBER',
        }
        defaults.update(kwargs)
        return User.objects.create_user(email=email, **defaults)

    def _profile(self, user, status=MemberProfile.Status.APPROVED):
        return MemberProfile.objects.create(
            user=user,
            first_name='Test',
            last_name='User',
            student_number=f'SN{user.pk}',
            course='BSCS',
            year_level='1',
            section='A',
            contact_number='09170000000',
            membership_status=status,
        )

    def test_unauthenticated_returns_aggregate_counts(self):
        self._profile(self._user('m1@example.com'))
        self._profile(self._user('m2@example.com'), MemberProfile.Status.PENDING)
        self._profile(self._user('m3@example.com'), MemberProfile.Status.EXPIRED)
        self._user('officer@example.com', role='OFFICER')
        self._user('admin@example.com', role='ADMIN')

        res = self.client.get(self.url)

        self.assertEqual(res.status_code, 200)
        self.assertEqual(set(res.data.keys()), {'members', 'officers'})
        self.assertEqual(res.data['members'], 3)
        self.assertEqual(res.data['officers'], 2)
        self.assertIsInstance(res.data['members'], int)
        self.assertIsInstance(res.data['officers'], int)

    def test_officers_excludes_superuser_inactive_and_plain_users(self):
        self._user('super@example.com', role='ADMIN', is_superuser=True, is_staff=True)
        self._user('inactive@example.com', role='OFFICER', is_active=False)
        self._user('member@example.com', role='MEMBER')
        self._user('officer@example.com', role='OFFICER')

        res = self.client.get(self.url)

        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data['officers'], 1)

    def test_response_contains_no_pii(self):
        user = self._user('pii@example.com', first_name='Juan', last_name='Dela Cruz')
        self._profile(user)

        res = self.client.get(self.url)

        self.assertEqual(res.status_code, 200)
        self.assertEqual(set(res.data.keys()), {'members', 'officers'})
        body = str(res.data)
        for leaked in ('pii@example.com', 'Juan', 'Dela Cruz', 'SN', 'username'):
            self.assertNotIn(leaked, body)

    def test_write_methods_return_405(self):
        for method in ('post', 'put', 'patch', 'delete'):
            with self.subTest(method=method):
                res = getattr(self.client, method)(self.url, {}, format='json')
                self.assertEqual(res.status_code, 405)

    # SimpleRateThrottle.THROTTLE_RATES is bound at class-definition time,
    # so override_settings(REST_FRAMEWORK=...) has no effect — patch it directly.
    @patch.object(PublicStatsAnonThrottle, 'THROTTLE_RATES', {'public_stats': '3/minute'})
    def test_throttle_after_limit(self):
        for _ in range(3):
            res = self.client.get(self.url)
            self.assertEqual(res.status_code, 200)

        res = self.client.get(self.url)
        self.assertEqual(res.status_code, 429)


class ClientRequestIdCorsTests(SimpleTestCase):
    def test_preflight_allows_client_request_id(self):
        response = self.client.options(
            '/api/members/',
            HTTP_ORIGIN='http://localhost:5173',
            HTTP_ACCESS_CONTROL_REQUEST_METHOD='POST',
            HTTP_ACCESS_CONTROL_REQUEST_HEADERS=(
                'authorization,content-type,x-client-request-id'
            ),
        )

        allowed_headers = response.headers.get('Access-Control-Allow-Headers', '')
        self.assertIn('x-client-request-id', allowed_headers.lower())


class IdempotencyMiddlewareTests(TestCase):
    def setUp(self):
        self.factory = RequestFactory()
        self.calls = []

        def get_response(request):
            self.calls.append(request)
            return JsonResponse({'ok': True, 'n': len(self.calls)}, status=201)

        self.middleware = IdempotencyMiddleware(get_response)

    def _post(self, path='/api/test/', key='key-1', **extra):
        request = self.factory.post(path, data='{}', content_type='application/json')
        if key is not None:
            request.META['HTTP_X_CLIENT_REQUEST_ID'] = key
        request.user = None
        for k, v in extra.items():
            setattr(request, k, v)
        return self.middleware(request)

    def test_first_request_processes_and_stores(self):
        res = self._post()
        self.assertEqual(res.status_code, 201)
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(IdempotencyKey.objects.count(), 1)

    def test_repeat_key_replays_stored_response(self):
        first = self._post()
        second = self._post()
        self.assertEqual(first.status_code, 201)
        self.assertEqual(second.status_code, 201)
        self.assertEqual(second.content, first.content)
        # The mutation ran exactly once.
        self.assertEqual(len(self.calls), 1)

    def test_different_key_processes_again(self):
        self._post(key='a')
        self._post(key='b')
        self.assertEqual(len(self.calls), 2)

    def test_missing_header_passes_through(self):
        self._post(key=None)
        self._post(key=None)
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(IdempotencyKey.objects.count(), 0)

    def test_non_api_path_passes_through(self):
        self._post(path='/other/test/')
        self._post(path='/other/test/')
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(IdempotencyKey.objects.count(), 0)

    def test_get_requests_pass_through(self):
        request = self.factory.get('/api/test/')
        request.META['HTTP_X_CLIENT_REQUEST_ID'] = 'key-1'
        request.user = None
        self.middleware(request)
        self.middleware(request)
        self.assertEqual(len(self.calls), 2)

    def test_in_flight_marker_returns_409(self):
        IdempotencyKey.objects.create(
            key='anon:key-1', method='POST', path='/api/test/'
        )
        res = self._post()
        self.assertEqual(res.status_code, 409)
        self.assertEqual(len(self.calls), 0)

    def test_stale_in_flight_marker_is_taken_over(self):
        marker = IdempotencyKey.objects.create(
            key='anon:key-1', method='POST', path='/api/test/'
        )
        IdempotencyKey.objects.filter(pk=marker.pk).update(
            created_at=timezone.now() - timedelta(minutes=30)
        )
        res = self._post()
        self.assertEqual(res.status_code, 201)
        self.assertEqual(len(self.calls), 1)

    def test_keys_are_scoped_per_user(self):
        from django.contrib.auth import get_user_model
        User = get_user_model()
        user = User.objects.create_user(
            email='idem@example.com', username='idem', password='x', role='MEMBER'
        )
        request = self.factory.post('/api/test/', data='{}', content_type='application/json')
        request.META['HTTP_X_CLIENT_REQUEST_ID'] = 'shared-key'
        request.user = user
        self.middleware(request)

        anon = self.factory.post('/api/test/', data='{}', content_type='application/json')
        anon.META['HTTP_X_CLIENT_REQUEST_ID'] = 'shared-key'
        anon.user = None
        self.middleware(anon)

        # Same client key, different user → treated as distinct requests.
        self.assertEqual(len(self.calls), 2)
