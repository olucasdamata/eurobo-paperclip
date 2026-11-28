import { applyThreadComposer } from "./composer.js";
const brandName = "EuRobô.IA";
const dashboard = "/visao-projetos/";
let scheduled = false;

function addDashboardLink(menu, mobile = false) {
  if (!menu) return;
  const existing = menu.querySelector(":scope > .eurobo-dashboard-link");
  const prefix = location.pathname.split("/")[1];
  const url = new URL(dashboard, location.origin);
  if (prefix) url.searchParams.set("workspace", prefix.toUpperCase());
  if (existing) {
    if (existing.href !== url.href) existing.href = url.href;
    if (mobile) menu.style.gridTemplateColumns = `repeat(${menu.childElementCount}, minmax(0, 1fr))`;
    return;
  }
  const link = document.createElement("a");
  link.href = url;
  link.title = "Painel por empresa";
  link.setAttribute("aria-label", "Painel por empresa");
  link.className = mobile
    ? "eurobo-dashboard-link eurobo-dashboard-mobile"
    : "design-sidebar-item eurobo-dashboard-link eurobo-dashboard-desktop";
  const icon = document.createElement("span");
  icon.className = "eurobo-dashboard-icon";
  icon.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.textContent = "Painel";
  link.append(icon, label);
  menu.append(link);
  if (mobile) menu.style.gridTemplateColumns = `repeat(${menu.childElementCount}, minmax(0, 1fr))`;
}

function applyBrand() {
  const parts = document.title.split(" • ");
  if (parts.at(-1) === "Paperclip") {
    parts.pop();
    if (parts.at(-1) === brandName) parts.pop();
    document.title = [...parts, brandName].join(" • ");
  }
  const selector = document.querySelector('.design-sidebar-brand button[aria-label*="organization switcher"]');
  if (!selector || selector.classList.contains("eurobo-organization")) return;
  selector.classList.add("eurobo-organization");
}

function schedule() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    applyBrand();
    addDashboardLink(document.querySelector("aside.coordinator-sidebar .design-sidebar-primary.my-2"));
    addDashboardLink(document.querySelector("nav.mobile-bottom-nav > div"), true);
    applyThreadComposer();
  });
}

new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
schedule();
