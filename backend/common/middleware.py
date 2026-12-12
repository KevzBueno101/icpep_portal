"""Idempotency middleware for the offline mutation queue.

The frontend stamps mutating requests with an X-Client-Request-Id header.
When the same key arrives again (offline queue replay, double submit, retry
after a timeout), the stored first response is replayed instead of running
the mutation twice.

Only applies to /api/ unsafe methods carrying the header — everything else
passes through untouched.
"""

import logging
import random
from datetime import timedelta

from django.db import IntegrityError, transaction
from django.http import HttpResponse, JsonResponse, StreamingHttpResponse
from django.utils import timezone

from .models import IdempotencyKey

logger = logging.getLogger(__name__)

UNSAFE_METHODS = {'POST', 'PUT', 'PATCH', 'DELETE'}
API_PREFIX = '/api/'

# A marker row with no status_code means a request is in flight. If it's
# older than this, the original request almost certainly died — take over.
IN_FLIGHT_WINDOW = timedelta(minutes=10)
# Keys older than this are garbage-collected lazily (1% of requests).
RETENTION = timedelta(days=7)
CLEANUP_PROBABILITY = 0.01


class IdempotencyMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        client_key = request.headers.get('X-Client-Request-Id')
        if (
            request.method not in UNSAFE_METHODS
            or not client_key
            or not request.path.startswith(API_PREFIX)
        ):
            return self.get_response(request)

        if random.random() < CLEANUP_PROBABILITY:
            self._cleanup()

        lookup_key = self._lookup_key(request, client_key)
        outcome = self._acquire_marker(request, lookup_key)
        # _acquire_marker returns either a marker row or a ready response.
        if isinstance(outcome, IdempotencyKey):
            response = self.get_response(request)
            self._store_result(outcome, response)
            return response
        return outcome

    # ── internals ──────────────────────────────────────────────────────────

    @staticmethod
    def _user_for(request):
        user = getattr(request, 'user', None)
        if user is not None and getattr(user, 'is_authenticated', False):
            return user
        return None

    @staticmethod
    def _user_id(request):
        user = IdempotencyMiddleware._user_for(request)
        return getattr(user, 'id', None)

    @staticmethod
    def _lookup_key(request, client_key):
        return f'{IdempotencyMiddleware._user_id(request) or "anon"}:{client_key}'

    def _new_marker(self, request, lookup_key):
        # Wrapped in atomic() so a duplicate-key IntegrityError rolls back to
        # a savepoint instead of poisoning an enclosing transaction (e.g.
        # ATOMIC_REQUESTS or a TestCase).
        with transaction.atomic():
            return IdempotencyKey.objects.create(
                key=lookup_key,
                user=self._user_for(request),
                method=request.method,
                path=request.path[:255],
            )

    def _acquire_marker(self, request, lookup_key):
        """Returns the marker row to fill in, or an HttpResponse to short-circuit."""
        try:
            return self._new_marker(request, lookup_key)
        except IntegrityError:
            pass

        existing = IdempotencyKey.objects.filter(key=lookup_key).first()
        if existing is None:
            # Row vanished between create and fetch — retry once as new.
            try:
                return self._new_marker(request, lookup_key)
            except IntegrityError:
                existing = IdempotencyKey.objects.filter(key=lookup_key).first()

        if existing is None:
            # Give up on bookkeeping — process without a marker.
            return self.get_response(request)

        # Completed request → replay the stored response verbatim.
        if existing.status_code is not None and existing.response_body is not None:
            return HttpResponse(
                existing.response_body,
                status=existing.status_code,
                content_type=existing.response_content_type or 'application/json',
            )

        # In-flight marker: fresh → tell the client to back off; stale → the
        # original request died, so take over the key.
        age = timezone.now() - existing.created_at
        if age < IN_FLIGHT_WINDOW:
            return JsonResponse(
                {'detail': 'An identical request is already being processed.'},
                status=409,
            )
        existing.delete()
        try:
            return self._new_marker(request, lookup_key)
        except IntegrityError:
            return JsonResponse(
                {'detail': 'An identical request is already being processed.'},
                status=409,
            )

    @staticmethod
    def _store_result(marker, response):
        try:
            if isinstance(response, StreamingHttpResponse):
                return
            body = response.content
            content_type = response.get('Content-Type', '') or ''
            # Only cache bodies we can faithfully replay. Binary/file
            # responses can't be reconstructed — drop the marker so a retry
            # reprocesses the mutation normally.
            if 'json' not in content_type and 'text' not in content_type:
                marker.delete()
                return
            marker.status_code = response.status_code
            marker.response_body = body.decode('utf-8', errors='replace')
            marker.response_content_type = content_type.split(';')[0].strip()
            marker.save(
                update_fields=[
                    'status_code',
                    'response_body',
                    'response_content_type',
                ]
            )
        except Exception:
            # Never let bookkeeping break the real response. Drop the marker
            # so a retry is allowed to reprocess the mutation.
            logger.exception('Failed to store idempotency result')
            try:
                marker.delete()
            except Exception:
                pass

    @staticmethod
    def _cleanup():
        try:
            IdempotencyKey.objects.filter(
                created_at__lt=timezone.now() - RETENTION
            ).delete()
        except Exception:
            logger.exception('Idempotency key cleanup failed')
