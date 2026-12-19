import {
  advanceRollout,
  ApiError,
  getRolloutState,
  listRolloutPlans,
  setRolloutPlan,
} from "../api/api";
import template from "../templates/components/flag-rollout.hbs";
import type { RolloutPlan, RolloutState } from "../types/onlineconf";

const STATUS: Record<RolloutState["status"], string> = {
  unassigned: "Регламент не привязан.",
  waiting: "Ожидание следующего этапа",
  pending_approval: "Требуется подтверждение",
  done: "Раскатка завершена",
};

type WriteRollout = (action: (signal: AbortSignal) => Promise<void>) => Promise<void>;

/** Показывает состояние раскатки и передаёт запись общей карточке для обновления версии. */
export function mountFlagRollout(
  host: HTMLElement,
  keyId: string,
  write: WriteRollout,
  onAccessError: (error: ApiError) => void,
  onManagedChange: (managed: boolean | null) => void
) {
  host.innerHTML = template({});
  const fields = host.querySelector("fieldset")!;
  const select = host.querySelector("select")!;
  const stateText = host.querySelector<HTMLElement>("[data-rollout-state]")!;
  const message = host.querySelector<HTMLElement>("[data-rollout-message]")!;
  const scheduleHint = host.querySelector<HTMLElement>("[data-rollout-schedule-hint]")!;
  const lockHint = host.querySelector<HTMLElement>("[data-rollout-lock-hint]")!;
  const bind = host.querySelector<HTMLButtonElement>("[data-rollout-bind]")!;
  const unbind = host.querySelector<HTMLButtonElement>("[data-rollout-unbind]")!;
  const approve = host.querySelector<HTMLButtonElement>("[data-rollout-approve]")!;
  const rollback = host.querySelector<HTMLButtonElement>("[data-rollout-rollback]")!;
  const reload = host.querySelector<HTMLButtonElement>("[data-rollout-reload]")!;
  const events = new AbortController();
  const { signal } = events;
  let request: AbortController | undefined;
  let plans: RolloutPlan[] = [];
  let state: RolloutState | null = null;
  let ready = false;
  let writeLocked = false;
  let busy = false;
  let hasPendingSchedule = false;

  function syncControls(): void {
    fields.disabled = !ready || writeLocked || busy || Boolean(request);
    lockHint.hidden = !writeLocked;
    reload.disabled = busy || Boolean(request);
    bind.disabled = hasPendingSchedule || !select.value || select.value === state?.plan?.id;
    scheduleHint.hidden = !hasPendingSchedule;
    unbind.hidden = !state?.plan;
    approve.hidden = state?.status !== "pending_approval";
    rollback.hidden = !state?.plan || state.step === null || state.step === 0;
  }

  function showState(): void {
    const plan = state?.plan;
    const selected = select.value;
    select.replaceChildren(
      new Option("Выберите регламент", ""),
      ...plans.map(({ name, id }) => new Option(name, id))
    );
    select.value = Array.from(select.options).some(
      ({ value }) => value === selected && value !== ""
    )
      ? selected
      : (plan?.id ?? "");
    if (!state?.plan) {
      stateText.textContent = STATUS.unassigned;
      return;
    }

    const details = [state.plan.name, STATUS[state.status]];
    details.push(state.plan.steps.map((percent) => `${percent}%`).join(" → "));
    details.push(`Текущая раскатка: ${state.current_percent}%`);
    if (state.step !== null) details.push(`Текущий этап: ${state.step + 1}`);
    if (state.next_percent !== null) details.push(`Следующий этап: ${state.next_percent}%`);
    if (state.step_ready_at && state.status === "waiting") {
      const date = new Date(state.step_ready_at);
      if (!Number.isNaN(date.getTime())) details.push(`Не раньше ${date.toLocaleString("ru-RU")}`);
    }
    stateText.textContent = details.join(" · ");
  }

  async function refresh(includePlans: boolean): Promise<void> {
    if (request || busy || signal.aborted) return;
    const current = new AbortController();
    request = current;
    const timeout = window.setTimeout(() => current.abort(), 10_000);
    if (includePlans) message.textContent = "Загружаем состояние раскатки…";
    syncControls();

    try {
      const [nextState, nextPlans] = await Promise.all([
        getRolloutState(keyId, current.signal),
        includePlans ? listRolloutPlans(current.signal) : plans,
      ]);
      if (signal.aborted) return;
      state = nextState;
      plans = nextPlans;
      ready = true;
      onManagedChange(state.plan !== null);
      showState();
      message.textContent = "";
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ApiError && error.status === 401) {
        onAccessError(error);
        return;
      }
      ready = false;
      onManagedChange(null);
      stateText.textContent = "";
      message.textContent = "Не удалось получить состояние раскатки. Обновите его вручную.";
    } finally {
      current.abort();
      window.clearTimeout(timeout);
      request = undefined;
      if (!signal.aborted) syncControls();
    }
  }

  function change(
    confirmation: string,
    action: (version: number, requestSignal: AbortSignal) => Promise<void>
  ): void {
    if (!state || fields.disabled || !window.confirm(confirmation)) return;
    const { version } = state;
    onManagedChange(null);
    void write((requestSignal) => action(version, requestSignal)).then(() => refresh(true));
  }

  select.addEventListener("change", syncControls, { signal });
  reload.addEventListener("click", () => void refresh(true), { signal });
  bind.addEventListener(
    "click",
    () => {
      const plan = plans.find(({ id }) => id === select.value);
      if (!plan || plan.steps.length < 2 || hasPendingSchedule) return;
      change(
        `Привязать «${plan.name}»? Раскатка начнётся с ${plan.steps[0]}%.`,
        (version, requestSignal) => setRolloutPlan(keyId, plan.id, version, requestSignal)
      );
    },
    { signal }
  );
  unbind.addEventListener(
    "click",
    () => {
      if (!state?.plan) return;
      change("Отвязать регламент от флага?", (version, requestSignal) =>
        setRolloutPlan(keyId, null, version, requestSignal)
      );
    },
    { signal }
  );
  approve.addEventListener(
    "click",
    () => {
      if (state?.status !== "pending_approval") return;
      change("Подтвердить переход на следующий этап?", (version, requestSignal) =>
        advanceRollout(keyId, "approve", version, requestSignal)
      );
    },
    { signal }
  );
  rollback.addEventListener(
    "click",
    () => {
      if (rollback.hidden) return;
      change("Откатить раскатку на предыдущий этап?", (version, requestSignal) =>
        advanceRollout(keyId, "rollback", version, requestSignal)
      );
    },
    { signal }
  );

  const poll = window.setInterval(() => {
    if (ready && state?.status === "waiting") void refresh(false);
  }, 15_000);
  void refresh(true);

  return {
    setContext(locked: boolean, saving: boolean, pendingSchedule: boolean): void {
      writeLocked = locked;
      busy = saving;
      hasPendingSchedule = pendingSchedule;
      syncControls();
    },
    destroy(): void {
      events.abort();
      request?.abort();
      window.clearInterval(poll);
      host.replaceChildren();
    },
  };
}
