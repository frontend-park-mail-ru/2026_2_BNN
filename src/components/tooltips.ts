/** Показывает одну общую подсказку для динамически обновляемого интерфейса. */
export function initTooltips(): void {
  const tooltip = document.createElement("div");
  tooltip.className = "app-tooltip";
  tooltip.setAttribute("aria-hidden", "true");
  const selector = "[data-tooltip], [data-tooltip-overflow], .icon-button[aria-label]";
  let active: Element | null = null;
  let timer: number | undefined;

  function hide(): void {
    window.clearTimeout(timer);
    active = null;
    tooltip.remove();
  }

  function show(trigger: Element): void {
    if (!trigger.isConnected || trigger.closest("[data-moving], [hidden], [data-note-menu-panel]"))
      return;
    if (!trigger.matches(":hover, :focus-visible")) return;
    const overflow = trigger.getAttribute("data-tooltip-overflow");
    const label = overflow ? trigger.querySelector(overflow) : trigger;
    if (!label || (overflow && label.scrollWidth <= label.clientWidth)) return;
    const text = overflow
      ? label.textContent
      : trigger.getAttribute("data-tooltip") || trigger.getAttribute("aria-label");
    if (!text?.trim()) return;

    tooltip.textContent = text;
    (trigger.closest("dialog[open]") ?? document.body).append(tooltip);
    const rect = label.getBoundingClientRect();
    const width = document.documentElement.clientWidth;
    const left = Math.min(rect.left, width - tooltip.offsetWidth - 8);
    const below = rect.bottom + 6;
    const top =
      below + tooltip.offsetHeight <= window.innerHeight - 8
        ? below
        : rect.top - tooltip.offsetHeight - 6;
    tooltip.style.left = `${Math.max(8, left)}px`;
    tooltip.style.top = `${Math.max(8, top)}px`;
  }

  function enter(event: PointerEvent | FocusEvent): void {
    if (event instanceof PointerEvent && (event.pointerType === "touch" || event.buttons !== 0))
      return;
    const trigger = event.target instanceof Element ? event.target.closest(selector) : null;
    if (!trigger || trigger === active || trigger.closest("[hidden], [data-moving]")) return;
    if (event.type === "focusin" && !trigger.matches(":focus-visible")) return;
    hide();
    active = trigger;
    timer = window.setTimeout(() => show(trigger), 350);
  }

  function leave(event: PointerEvent | FocusEvent): void {
    if (
      active &&
      event.target instanceof Node &&
      active.contains(event.target) &&
      !(event.relatedTarget instanceof Node && active.contains(event.relatedTarget))
    )
      hide();
  }

  document.addEventListener("pointerover", enter);
  document.addEventListener("pointerout", leave);
  document.addEventListener("focusin", enter);
  document.addEventListener("focusout", leave);
  document.addEventListener("pointerdown", hide, { capture: true });
  document.addEventListener("gotpointercapture", hide, { capture: true });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hide();
  });
  window.addEventListener("scroll", hide, { capture: true });
  window.addEventListener("resize", hide);
  new MutationObserver(() => {
    if (active && (!active.isConnected || active.closest("[hidden], dialog:not([open])"))) hide();
  }).observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["hidden", "open"],
  });
}
