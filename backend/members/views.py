import contextlib
from datetime import date, timedelta

from django.core.files.base import ContentFile
from django.db.models import Count
from django.db.models.functions import TruncDate, TruncMonth
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import generics, permissions, status
from rest_framework.response import Response
from rest_framework.views import APIView

from audit_logs.models import AuditLog
from audit_logs.utils import log_action
from authentication.models import LoginEvent
from common.realtime import broadcast_member_update
from permissions import (
    CanManageMembership,
    IsOwnerOrCanManageMembership,
    _is_admin_or_president,
    can_view_member_data,
)

from .emails import notify_member_approved
from .models import MemberProfile, PaymentSettings, PaymentTransaction
from .receipt_generator import FIRST_REF_SEQUENCE, generate_receipt_png
from .serializers import (
    MemberApprovalSerializer,
    MemberCreateSerializer,
    MemberProfileSerializer,
    MemberRenewSerializer,
    PaymentSettingsSerializer,
    PaymentTransactionSerializer,
)


def get_current_academic_year():
    today = date.today()
    if today.month >= 8:
        return f"{today.year}-{today.year + 1}"
    return f"{today.year - 1}-{today.year}"


def generate_ref_number():
    year = date.today().year
    prefix = f"ICPEP-{year}-"
    last_txn = PaymentTransaction.objects.filter(
        reference_number__startswith=prefix
    ).order_by('-reference_number').first()
    last_seq = int(last_txn.reference_number.split('-')[-1]) if last_txn else 0
    next_seq = max(last_seq + 1, FIRST_REF_SEQUENCE)
    return f"{prefix}{next_seq:04d}"


class MemberListAPIView(generics.ListCreateAPIView):
    """List member profiles.

    - Admin can list all members.
    - Member can list their own profile (so the frontend dashboard can load it).
    """
    queryset = MemberProfile.objects.all().order_by('-created_at')
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        # Admins/President with membership access can see all members.
        if can_view_member_data(self.request.user):
            return MemberProfile.objects.all().order_by('-created_at')
        if _is_admin_or_president(self.request.user):
            # RESTRICTED admins must not see member data at all.
            return MemberProfile.objects.none()
        # Members can only see their own profile.
        return MemberProfile.objects.filter(user=self.request.user).order_by('-created_at')

    def get_serializer_class(self):
        if self.request.method == 'POST':
            return MemberCreateSerializer
        return MemberProfileSerializer

    def create(self, request, *args, **kwargs):
        # RESTRICTED admins cannot create members via admin panel.
        if _is_admin_or_president(request.user) and getattr(request.user, 'access_level', None) == 'RESTRICTED':
            return Response(
                {'detail': 'Restricted accounts cannot create members.'},
                status=status.HTTP_403_FORBIDDEN
            )

        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        profile = serializer.save()

        # Log member creation
        if _is_admin_or_president(request.user):
            log_action(
                user=request.user,
                action_type=AuditLog.ActionType.MEMBER_CREATED,
                entity_type=AuditLog.EntityType.MEMBER,
                entity_id=profile.id,
                entity_name=f"{profile.first_name} {profile.last_name}",
                details={'email': profile.user.email},
                request=request
            )

        broadcast_member_update("members")

        # Return full profile in GET format
        response_serializer = MemberProfileSerializer(profile)
        return Response(response_serializer.data, status=status.HTTP_201_CREATED)


class PublicMemberStatsAPIView(APIView):
    """Public, read-only membership counts for the landing page."""

    permission_classes = [permissions.AllowAny]

    def get(self, request):
        profiles = MemberProfile.objects.all()
        return Response({
            'registered_members': profiles.count(),
            'approved_members': profiles.filter(
                membership_status=MemberProfile.Status.APPROVED
            ).count(),
        })


class MemberStatsAPIView(APIView):
    """Aggregate membership stats for the admin dashboard.

    - ``status_counts``: number of members per ``membership_status``.
    - ``monthly_growth``: new members per month (by ``created_at``),
      zero-filled from the earliest member month through the current month.
    - ``login_daily``: distinct members who logged in per day over the last
      30 days, zero-filled and chronological (oldest first).
    """
    permission_classes = [CanManageMembership]

    LOGIN_WINDOW_DAYS = 30

    def get(self, request):
        profiles = MemberProfile.objects.all()

        status_counts = {
            status_value: 0
            for status_value, _label in MemberProfile.Status.choices
        }
        for row in profiles.values('membership_status').annotate(count=Count('id')):
            status = row.get('membership_status')
            if status in status_counts:
                status_counts[status] = row['count']

        month_counts = {}
        rows = (
            profiles
            .annotate(month=TruncMonth('created_at'))
            .values('month')
            .annotate(count=Count('id'))
            .order_by('month')
        )
        for row in rows:
            month = row.get('month')
            if month is not None:
                month_counts[month.date()] = row['count']

        monthly_growth = []
        if month_counts:
            cursor = min(month_counts)
            today = date.today().replace(day=1)
            while cursor <= today:
                monthly_growth.append({
                    'month': cursor.strftime('%Y-%m'),
                    'count': month_counts.get(cursor, 0),
                })
                next_year = cursor.year + 1 if cursor.month == 12 else cursor.year
                next_month = 1 if cursor.month == 12 else cursor.month + 1
                cursor = date(next_year, next_month, 1)

        login_start = timezone.localdate() - timedelta(days=self.LOGIN_WINDOW_DAYS - 1)
        login_counts = {}
        for row in (
            LoginEvent.objects.filter(
                created_at__date__gte=login_start,
                user__role='MEMBER',
            )
            .annotate(day=TruncDate('created_at'))
            .values('day')
            .annotate(count=Count('user', distinct=True))
        ):
            day = row.get('day')
            if day is None:
                continue
            # Some backends return a datetime for date truncation.
            if hasattr(day, 'date'):
                day = day.date()
            login_counts[day] = row['count']
        login_daily = []
        for offset in range(self.LOGIN_WINDOW_DAYS):
            day = login_start + timedelta(days=offset)
            login_daily.append({
                'date': day.isoformat(),
                'count': login_counts.get(day, 0),
            })

        return Response({
            'total': profiles.count(),
            'status_counts': status_counts,
            'monthly_growth': monthly_growth,
            'login_daily': login_daily,
        })


class MemberRetrieveUpdateAPIView(generics.RetrieveUpdateDestroyAPIView):
    queryset = MemberProfile.objects.all()
    serializer_class = MemberProfileSerializer

    def get_permissions(self):
        """
        - GET: owner OR admin with membership access can view (not RESTRICTED).
        - PUT/PATCH: owner OR admin with membership access can edit.
        - DELETE: only admin with membership access can delete.
        """
        if self.request.method == 'DELETE':
            return [permissions.IsAuthenticated(), CanManageMembership()]
        return [permissions.IsAuthenticated(), IsOwnerOrCanManageMembership()]

    def perform_update(self, serializer):
        profile = serializer.save()

        # Log member update
        if _is_admin_or_president(self.request.user):
            log_action(
                user=self.request.user,
                action_type=AuditLog.ActionType.MEMBER_UPDATED,
                entity_type=AuditLog.EntityType.MEMBER,
                entity_id=profile.id,
                entity_name=f"{profile.first_name} {profile.last_name}",
                details={'email': profile.user.email},
                request=self.request
            )

        broadcast_member_update("members")

    def perform_destroy(self, instance):
        entity_name = f"{instance.first_name} {instance.last_name}"
        entity_id = instance.id
        member_user = instance.user
        member_email = member_user.email if member_user else ''

        # Delete the profile first, then the auth user so the account is gone
        # from the database entirely (login must not work for a deleted member).
        super().perform_destroy(instance)
        if member_user is not None:
            member_user.delete()

        # Log member deletion
        if _is_admin_or_president(self.request.user):
            log_action(
                user=self.request.user,
                action_type=AuditLog.ActionType.MEMBER_DELETED,
                entity_type=AuditLog.EntityType.MEMBER,
                entity_id=entity_id,
                entity_name=entity_name,
                details={'email': member_email},
                request=self.request
            )

        broadcast_member_update("members")


class PaymentSettingsAPIView(APIView):
    permission_classes = [permissions.AllowAny]

    def get(self, request):
        settings_obj, _ = PaymentSettings.objects.get_or_create(id=1)
        return Response(PaymentSettingsSerializer(settings_obj).data)

    def patch(self, request):
        # Any authenticated admin with FULL_CONTROL (or the President) may
        # update payment settings, regardless of their specific position.
        if not (
            request.user
            and request.user.is_authenticated
            and getattr(request.user, 'can_manage_roles', False)
        ):
            return Response({'detail': 'Permission denied.'}, status=status.HTTP_403_FORBIDDEN)
        settings_obj, _ = PaymentSettings.objects.get_or_create(id=1)
        serializer = PaymentSettingsSerializer(settings_obj, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()

        # Log payment settings update
        log_action(
            user=request.user,
            action_type=AuditLog.ActionType.PAYMENT_SETTINGS_UPDATED,
            entity_type=AuditLog.EntityType.PAYMENT_SETTINGS,
            entity_id=1,
            entity_name='Payment Settings',
            details=request.data,
            request=request
        )

        broadcast_member_update("payment-settings")

        return Response(serializer.data)


class MemberApproveAPIView(APIView):
    permission_classes = [CanManageMembership]

    def post(self, request, pk):
        profile = get_object_or_404(MemberProfile, pk=pk)
        serializer = MemberApprovalSerializer(profile, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        old_status = profile.membership_status
        serializer.save()
        new_status = profile.membership_status

        # When approving, auto-create a PaymentTransaction + e-receipt
        if new_status == 'APPROVED':
            txn_data = {
                'member': profile,
                'transaction_type': 'RENEWAL' if old_status == 'EXPIRED' else 'REGISTRATION',
                'payment_method': profile.payment_method or 'ON_HAND',
                'fee_amount': profile.fee_amount,
                'status': 'VERIFIED',
                'reference_number': generate_ref_number(),
                'academic_year': get_current_academic_year(),
                'approved_by_name': f"{request.user.first_name} {request.user.last_name}",
                'approved_by_position': request.user.position or '',
            }
            transaction = PaymentTransaction.objects.create(**txn_data)

            # Copy payment proof image from member profile
            if profile.payment_proof_image:
                transaction.payment_proof_image = profile.payment_proof_image
                transaction.save(update_fields=['payment_proof_image'])

            try:
                receipt_bytes = generate_receipt_png(transaction, profile)
                transaction.receipt_image.save(
                    f"receipt_{transaction.reference_number}.png",
                    ContentFile(receipt_bytes),
                    save=True,
                )
            except Exception as e:
                import logging
                logging.getLogger(__name__).warning(
                    "Failed to generate receipt for %s: %s",
                    transaction.reference_number, e
                )

            # Notify the member that their account has been approved (non-blocking)
            with contextlib.suppress(Exception):
                notify_member_approved(profile)

        # Log member approval/rejection
        if new_status == 'APPROVED':
            action_type = AuditLog.ActionType.MEMBER_APPROVED
        elif new_status == 'REJECTED':
            action_type = AuditLog.ActionType.MEMBER_REJECTED
        else:
            action_type = AuditLog.ActionType.MEMBER_UPDATED

        log_action(
            user=request.user,
            action_type=action_type,
            entity_type=AuditLog.EntityType.MEMBER,
            entity_id=profile.id,
            entity_name=f"{profile.first_name} {profile.last_name}",
            details={
                'email': profile.user.email,
                'old_status': old_status,
                'new_status': new_status,
                **(
                    {
                        'approved_by': f"{request.user.first_name} {request.user.last_name}".strip(),
                        'approved_by_position': request.user.position or '',
                    }
                    if new_status in ('APPROVED', 'REJECTED')
                    else {}
                ),
            },
            request=request
        )

        broadcast_member_update("members")

        return Response(MemberProfileSerializer(profile).data, status=status.HTTP_200_OK)


class MemberRenewAllAPIView(APIView):
    """Set all currently APPROVED members to EXPIRED.

    This sends members to the renewal page so they can submit a new year level,
    proof of payment, and COE/ID document. After renewal submission, their status
    becomes PENDING and they wait for admin approval.

    Accepts an optional body: ``{"fee": "SEMESTER" | "PLUS" | "ALL"}`` to renew
    only members of a specific membership fee plan (defaults to ``ALL``).
    """
    permission_classes = [CanManageMembership]

    def post(self, request):
        approved_qs = MemberProfile.objects.filter(membership_status=MemberProfile.Status.APPROVED)

        fee = str(request.data.get('fee') or 'ALL').upper()
        if fee in (MemberProfile.MembershipFee.SEMESTER, MemberProfile.MembershipFee.PLUS):
            approved_qs = approved_qs.filter(membership_fee=fee)

        renewed_count = approved_qs.update(membership_status=MemberProfile.Status.EXPIRED)

        # Log year-end reset (members expired)
        log_action(
            user=request.user,
            action_type=AuditLog.ActionType.YEAR_END_RESET,
            entity_type=AuditLog.EntityType.MEMBER,
            entity_name=f'Approved Members ({fee})',
            details={'expired_count': renewed_count, 'type': 'members_expired', 'fee': fee},
            request=request
        )

        broadcast_member_update("members")

        return Response({'renewed_count': renewed_count}, status=status.HTTP_200_OK)


class MemberRenewAPIView(APIView):
    """Allow a member to renew their membership by submitting year_level and payment_proof_image.

    This endpoint is used by the frontend MembershipPending page.
    Resets the member's status to PENDING so an admin can re-approve.
    """
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        user = request.user
        profile = get_object_or_404(MemberProfile, user=user)

        # Allow EXPIRED or REJECTED members to renew; PENDING/APPROVED are handled elsewhere
        if profile.membership_status not in [MemberProfile.Status.EXPIRED, MemberProfile.Status.REJECTED]:
            return Response(
                {'detail': 'Renewal is only available for expired or rejected memberships.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        serializer = MemberRenewSerializer(profile, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        profile.membership_status = MemberProfile.Status.PENDING
        serializer.save()

        broadcast_member_update("members")

        return Response(
            MemberProfileSerializer(profile).data,
            status=status.HTTP_200_OK
        )


class MemberTransactionListAPIView(generics.ListAPIView):
    """List all payment transactions for the authenticated member."""
    permission_classes = [permissions.IsAuthenticated]
    serializer_class = PaymentTransactionSerializer

    def get_queryset(self):
        user = self.request.user
        if _is_admin_or_president(user):
            qs = PaymentTransaction.objects.all().order_by('-created_at')
            member_id = self.request.query_params.get('member')
            if member_id:
                qs = qs.filter(member_id=member_id)
            return qs
        try:
            profile = MemberProfile.objects.get(user=user)
        except MemberProfile.DoesNotExist:
            return PaymentTransaction.objects.none()
        return PaymentTransaction.objects.filter(member=profile).order_by('-created_at')
