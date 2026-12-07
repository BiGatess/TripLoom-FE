import type { RouteContext } from '@/app/router';
import type { PaymentRecord } from '@/api/contracts';
import { isAppError, toUserErrorMessage } from '@/api/errors';
import { paymentsService } from '@/features/payments/payments.service';
import { renderErrorPage } from '@/features/system/pages/ErrorPage';
import { renderMemberShell } from '@/layouts/member/MemberShell';
import { renderErrorBanner, renderLoadingSkeleton } from '@/shared/components/EmptyErrorState';
import { showToast } from '@/shared/components/Toast';
import { copyToClipboard, escapeHtml } from '@/shared/utils/dom';
import { formatCountdownMmSs, formatDateVi, formatVnd, secondsRemaining } from '@/shared/utils/format';

function transferPanel(info: PaymentRecord['transferInstructions']): string {
  if (!info) return '<h2 class="font-headline text-headline-md">Chưa cấu hình nhận chuyển khoản</h2><p>Vui lòng chưa chuyển tiền cho đơn này.</p>';
  const fields = [
    ['Ngân hàng', info.bankName], ['Chủ tài khoản', info.accountName],
    ['Số tài khoản', info.accountNumber], ['Số tiền (VND)', String(info.amountVnd)],
    ['Nội dung chuyển khoản', info.content],
  ];
  return `<h2 class="font-headline text-headline-md">Chuyển khoản ngân hàng</h2>
    <div class="grid gap-space-5 md:grid-cols-[200px_1fr] items-start">
      <img width="200" height="200" src="${escapeHtml(info.qrUrl)}" alt="Mã QR chuyển khoản cho đơn này" referrerpolicy="no-referrer" class="rounded-lg max-w-full" />
      <dl class="flex flex-col gap-space-3">${fields.map(([label, value]) => `<div>
        <dt class="text-text-secondary text-label-sm">${label}</dt><dd class="flex gap-space-3 items-center flex-wrap">
        <strong class="break-all">${escapeHtml(value)}</strong>
        <button type="button" data-copy="${escapeHtml(value)}" aria-label="Sao chép ${label}" class="text-primary text-label-sm">Sao chép</button></dd></div>`).join('')}</dl>
    </div>`;
}

export async function renderPaymentQrPage(ctx: RouteContext): Promise<void> {
  const bookingId = ctx.params.bookingId ?? '';
  const routeId = encodeURIComponent(bookingId);
  const main = renderMemberShell({ container: ctx.container, activeNav: 'bookings',
    contentHtml: `<div id="b04Root">${renderLoadingSkeleton(2)}</div>` });
  const root = main.querySelector<HTMLElement>('#b04Root')!;
  let stopped = false;
  let busy = false;
  let poll: number | undefined;
  let deadline: string | null = null;
  let signature = '';
  function stop() {
    stopped = true;
    window.clearTimeout(poll);
    window.clearInterval(clock);
  }

  async function refresh(manual = false) {
    if (busy || stopped) return;
    busy = true;
    window.clearTimeout(poll);
    const button = root.querySelector<HTMLButtonElement>('#checkPaymentBtn');
    if (button) button.disabled = true;
    try {
      const { booking, payment } = await paymentsService.checkPaymentStatus(bookingId);
      if (stopped) return;
      const pending = booking.status === 'PENDING_PAYMENT' && payment.status === 'PENDING';
      if (!pending) {
        stop();
        ctx.navigate(payment.status === 'NOT_REQUIRED' ? `/don-dich-vu/${routeId}` : `/thanh-toan/${routeId}/ket-qua`, { replace: true });
        return;
      }
      const remaining = secondsRemaining(payment.expiresAt);
      deadline = remaining > 0 ? payment.expiresAt : null;
      const next = JSON.stringify([payment, booking.serviceName, booking.serviceDate, booking.guestCount, remaining > 0]);
      if (signature !== next) {
        signature = next;
        root.innerHTML = `<div class="flex flex-col gap-space-4">
          <a href="/don-dich-vu/${routeId}" class="tl-back-btn self-start">← Chi tiết đơn ${escapeHtml(booking.id)}</a>
          <h1 class="font-headline text-headline-lg">Thanh toán dịch vụ</h1>
          <section class="bg-surface border border-border rounded-xl shadow-sm p-space-6 flex flex-col gap-space-4">
          <p>${escapeHtml(booking.serviceName)} · ${formatDateVi(booking.serviceDate)} · ${booking.guestCount} khách</p>
          <strong class="text-title-md">${formatVnd(payment.expectedAmountVnd)}</strong>
          <div class="text-text-secondary">Thời gian giữ chỗ còn <strong id="b04TimerVal">${formatCountdownMmSs(remaining)}</strong></div>
          <div id="transferPanel" class="flex flex-col gap-space-3">${remaining > 0 ? transferPanel(payment.transferInstructions) : 'Đang kiểm tra hạn giữ chỗ…'}</div>
          <button type="button" id="checkPaymentBtn" class="self-start min-h-[44px] px-space-6 rounded bg-primary text-on-primary font-label">Kiểm tra thanh toán</button>
          <p id="checkFeedback" role="status" class="text-text-secondary"></p></section></div>`;
      }
      const feedback = root.querySelector<HTMLElement>('#checkFeedback');
      if (feedback) feedback.textContent = manual ? 'Chưa ghi nhận thanh toán.' : '';
    } catch (err) {
      if (stopped) return;
      if (isAppError(err) && (err.status === 401 || err.status === 403 || err.status === 404)) {
        stop();
        renderErrorPage(ctx, { code: err.status === 404 ? '404' : '403', description: err.message });
        return;
      }
      const feedback = root.querySelector<HTMLElement>('#checkFeedback');
      if (feedback) feedback.textContent = toUserErrorMessage(err);
      else root.innerHTML = renderErrorBanner(toUserErrorMessage(err), 'retryB04');
    } finally {
      busy = false;
      if (!stopped) {
        const current = root.querySelector<HTMLButtonElement>('#checkPaymentBtn');
        if (current) current.disabled = false;
        poll = window.setTimeout(() => void refresh(), 5000);
      }
    }
  }

  const clock = window.setInterval(() => {
    if (!deadline) return;
    const remaining = secondsRemaining(deadline);
    const val = root.querySelector('#b04TimerVal');
    if (val) val.textContent = formatCountdownMmSs(remaining);
    if (remaining <= 0) {
      deadline = null;
      const panel = root.querySelector('#transferPanel');
      if (panel) panel.textContent = 'Đang kiểm tra hạn giữ chỗ…';
      if (!busy) void refresh();
    }
  }, 1000);
  ctx.onCleanup(stop);
  root.addEventListener('click', async (event) => {
    const target = (event.target as Element).closest<HTMLButtonElement>('button');
    if (target?.id === 'checkPaymentBtn' || target?.id === 'retryB04') {
      const feedback = root.querySelector('#checkFeedback');
      if (feedback) feedback.textContent = 'Đang kiểm tra…';
      void refresh(true);
    } else if (target?.dataset.copy) {
      const ok = await copyToClipboard(target.dataset.copy);
      if (!stopped) showToast(ok ? 'Đã sao chép.' : 'Vui lòng chọn và sao chép nội dung.', ok ? 'success' : 'info');
    }
  });
  await refresh();
}
