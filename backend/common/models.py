from django.conf import settings
from django.db import models


class IdempotencyKey(models.Model):
    """Records the outcome of a mutation so queued offline retries can be
    deduplicated. The frontend sends X-Client-Request-Id on mutating requests;
    the middleware stores the first response and replays it for repeats."""

    key = models.CharField(max_length=80, unique=True, db_index=True)
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='idempotency_keys',
    )
    method = models.CharField(max_length=10)
    path = models.CharField(max_length=255)
    # NULL until the request finishes — a row with no status_code means a
    # request is (or was) in flight.
    status_code = models.IntegerField(null=True, blank=True)
    response_body = models.TextField(null=True, blank=True)
    response_content_type = models.CharField(max_length=100, blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at']
        verbose_name = 'Idempotency Key'
        verbose_name_plural = 'Idempotency Keys'
