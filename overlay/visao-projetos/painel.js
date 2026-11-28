import { listWorkspaces, workspacePath } from "/eurobo-local/workspace.js";

let company = "";
let native = "";
const labels = {
  in_progress: "Em andamento", blocked: "Bloqueadas", in_review: "Em revisão",
  todo: "A fazer", backlog: "Backlog", done: "Concluídas", cancelled: "Canceladas", other: "Outras",
};
const projectLabels = {
  in_progress: "Em andamento", planned: "Planejado", active: "Ativo",
  paused: "Pausado", completed: "Concluído", cancelled: "Cancelado", backlog: "Backlog",
};
const order = Object.keys(labels);
const metrics = ["in_progress", "blocked", "in_review", "done"];
const otherGroup = { key: "outras-frentes", name: "Outras frentes" };
const workspace = document.querySelector("#workspace");
let companyGroups = [];
const $ = (selector) => document.querySelector(selector);
const grid = $("#projects");
const message = $("#message");
const details = $("#details");
const search = $("#search");
const filter = $("#filter");
const multiple = $("#multiple");
const refresh = $("#refresh");
const viewTitle = $("#view-title");
let projects = [];
let loaded = false;

async function get(path) {
  const response = await fetch(company + path, { cache: "no-store" });
  if (!response.ok) throw new Error(`Paperclip retornou ${response.status}`);
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error("O Paperclip retornou um formato inesperado");
  return rows;
}

async function getTasks() {
  const limit = 100;
  const tasks = new Map();
  for (let offset = 0; ; offset += limit) {
    const page = await get(`/issues?limit=${limit}&offset=${offset}&sortField=id&sortDir=asc&view=index`);
    for (const task of page) tasks.set(task.id, task);
    if (page.length < limit) return [...tasks.values()];
  }
}

function groupByProject(entries, tasks) {
  const groups = new Map(entries.filter((p) => !p.archivedAt).map((p) => [p.id, { ...p, tasks: [] }]));
  const unassigned = { id: null, name: "Sem projeto", tasks: [] };
  for (const task of tasks) {
    if (task.hiddenAt) continue;
    const project = groups.get(task.projectId);
    if (project) project.tasks.push(task);
    else if (!task.projectId) unassigned.tasks.push(task);
  }
  const active = [...groups.values()].filter((project) => project.tasks.length);
  active.sort((a, b) => b.tasks.length - a.tasks.length || a.name.localeCompare(b.name, "pt-BR"));
  if (unassigned.tasks.length) active.unshift(unassigned);
  return active;
}

const normalize = (text) => text.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
const state = (task) => Object.hasOwn(labels, task.status) ? task.status : "other";
const number = new Intl.NumberFormat("pt-BR");
const taskCount = (count) => `${number.format(count)} ${count === 1 ? "tarefa" : "tarefas"}`;
const projectCount = (count) => `${number.format(count)} ${count === 1 ? "projeto" : "projetos"}`;
function companyFor(project) {
  const separator = project.name.indexOf(" · ");
  if (separator < 1) return otherGroup;
  const name = project.name.slice(0, separator).trim();
  if (!name) return otherGroup;
  const key = "grupo-" + normalize(name);
  let group = companyGroups.find((entry) => entry.key === key);
  if (!group) {
    group = { key, name };
    companyGroups.push(group);
  }
  return group;
}

function setWorkspace(selected) {
  company = "/api/companies/" + encodeURIComponent(selected.id);
  native = workspacePath(selected);
  for (const link of document.querySelectorAll("[data-native-path]")) {
    link.href = native + link.dataset.nativePath;
  }
}

async function init() {
  try {
    const companies = await listWorkspaces();
    if (!companies.length) {
      $("#summary").textContent = "Crie uma organização para começar.";
      message.hidden = false;
      const link = document.createElement("a");
      link.href = "/onboarding";
      link.textContent = "Configurar Paperclip";
      message.replaceChildren(link);
      return;
    }
    for (const entry of companies) workspace.add(new Option(entry.name, entry.issuePrefix));
    const url = new URL(location.href);
    const chosen = companies.find((entry) => entry.issuePrefix === url.searchParams.get("workspace")) ?? companies[0];
    workspace.value = chosen.issuePrefix;
    $("#workspace-control").hidden = companies.length < 2;
    setWorkspace(chosen);
    workspace.addEventListener("change", () => {
      const url = new URL(location.href);
      url.searchParams.set("workspace", workspace.value);
      url.searchParams.delete("empresa");
      location.assign(url);
    });
    await load();
  } catch (error) {
    $("#summary").textContent = "Dados indisponíveis";
    message.hidden = false;
    message.textContent = error.message;
  }
}

function companyCardFor(group, entries) {
  const card = $("#company-template").content.firstElementChild.cloneNode(true);
  const link = card.querySelector("a");
  const url = new URL(location.href);
  url.searchParams.set("empresa", group.key);
  link.href = url;
  link.setAttribute("aria-label", `Ver projetos de ${group.name}`);
  card.querySelector("h2").textContent = group.name;
  const count = entries.filter((project) => project.id).length;
  const total = entries.reduce((sum, project) => sum + project.tasks.length, 0);
  const stats = card.querySelector(".company-count");
  stats.textContent = count ? `${projectCount(count)} · ${taskCount(total)}` : taskCount(total);
  stats.id = `count-${group.key}`;
  link.setAttribute("aria-describedby", stats.id);
  link.addEventListener("click", openCompany);
  return card;
}

function openCompany(event) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  history.pushState(null, "", event.currentTarget.href);
  render();
  viewTitle.focus();
}

function cardFor(project) {
  const card = $("#card-template").content.firstElementChild.cloneNode(true);
  const counts = Object.fromEntries(order.map((key) => [key, 0]));
  for (const task of project.tasks) counts[state(task)] += 1;
  const total = project.tasks.length;
  const eligible = total - counts.cancelled;
  const percent = eligible ? Math.round(100 * counts.done / eligible) : 0;

  card.querySelector("h2").textContent = project.name;
  const badge = card.querySelector(".project-status");
  badge.textContent = projectLabels[project.status] ?? "";
  badge.hidden = !badge.textContent;

  const ring = card.querySelector(".ring");
  ring.style.setProperty("--progress", `${percent}%`);
  ring.title = `${counts.done} concluídas de ${eligible} tarefas válidas. Canceladas fora do cálculo.`;
  ring.querySelector("strong").textContent = `${percent}%`;

  const rows = card.querySelector(".metrics");
  for (const key of metrics) {
    const row = document.createElement("div");
    row.className = "metric";
    row.dataset.state = key;
    const value = document.createElement("strong");
    value.textContent = number.format(counts[key]);
    row.append(labels[key], value);
    rows.append(row);
  }

  const segments = card.querySelector(".segments");
  for (const key of order.filter((key) => counts[key] > 0)) {
    const segment = document.createElement("span");
    segment.dataset.state = key;
    segment.style.flexGrow = counts[key];
    segments.append(segment);
  }
  card.querySelector(".task-total").textContent = taskCount(total);
  const button = card.querySelector(".expand");
  button.setAttribute("aria-label", `Abrir tarefas de ${project.name}`);
  button.addEventListener("click", () => openProject(project));
  return card;
}

function openProject(project) {
  $("#detail-title").textContent = project.name;
  $("#detail-count").textContent = taskCount(project.tasks.length);
  const description = $("#project-description");
  description.textContent = project.description?.trim() ?? "";
  description.hidden = !description.textContent;
  const list = $("#task-groups");
  list.replaceChildren();
  for (const key of order) {
    const tasks = project.tasks.filter((task) => state(task) === key);
    if (!tasks.length) continue;
    const group = document.createElement("section");
    group.className = "group";
    group.dataset.state = key;
    const name = document.createElement("h3");
    name.textContent = `${labels[key]} (${tasks.length})`;
    const rows = document.createElement("ul");
    for (const task of tasks) {
      const row = document.createElement("li");
      const link = document.createElement("a");
      link.className = "task";
      link.href = `${native}/issues/${encodeURIComponent(task.identifier || task.id)}`;
      const code = document.createElement("code");
      code.textContent = task.identifier || "";
      link.append(code, task.title);
      row.append(link);
      rows.append(row);
    }
    group.append(name, rows);
    list.append(group);
  }
  const link = $("#project-link");
  link.href = project.id ? `${native}/projects/${encodeURIComponent(project.urlKey || project.id)}/issues` : `${native}/issues/all`;
  details.showModal();
}

function render() {
  if (!loaded) return;
  const companyKey = new URLSearchParams(location.search).get("empresa");
  const selected = companyGroups.find((group) => group.key === companyKey);
  const query = normalize(search.value.trim());
  const results = projects.filter((project) =>
    (!selected || companyFor(project) === selected) &&
    (!multiple.checked || project.tasks.length > 1) &&
    (filter.value === "all" || project.tasks.some((task) => state(task) === filter.value)) &&
    (!query || normalize(companyFor(project).name).includes(query) || normalize(project.name).includes(query) ||
      project.tasks.some((task) => normalize(`${task.identifier || ""} ${task.title}`).includes(query))),
  );
  $("#company-nav").hidden = !selected;
  viewTitle.textContent = selected?.name ?? "Projetos por empresa";
  grid.setAttribute("aria-label", selected ? `Projetos de ${selected.name}` : "Empresas e frentes");
  const total = results.reduce((sum, project) => sum + project.tasks.length, 0);
  const count = results.filter((project) => project.id).length;
  $("#summary").textContent = `${projectCount(count)} · ${taskCount(total)}`;
  if (selected) {
    grid.replaceChildren(...results.map(cardFor));
  } else {
    const grouped = new Map();
    for (const project of results) {
      const group = companyFor(project);
      if (!grouped.has(group)) grouped.set(group, []);
      grouped.get(group).push(project);
    }
    grid.replaceChildren(...companyGroups
      .filter((group) => grouped.has(group))
      .map((group) => companyCardFor(group, grouped.get(group))));
  }
  message.hidden = results.length > 0;
  message.textContent = "Nenhum projeto corresponde a esses filtros.";
}

async function load() {
  refresh.disabled = true;
  refresh.textContent = "Atualizando…";
  try {
    const [entries, tasks] = await Promise.all([get("/projects"), getTasks()]);
    projects = groupByProject(entries, tasks);
    companyGroups = [otherGroup];
    projects.forEach(companyFor);
    companyGroups.sort((a, b) => Number(a === otherGroup) - Number(b === otherGroup) || a.name.localeCompare(b.name, "pt-BR"));
    loaded = true;
    render();
  } catch (error) {
    if (!loaded) $("#summary").textContent = "Dados indisponíveis";
    message.hidden = false;
    message.textContent = `Não foi possível atualizar. ${error.message}.`;
  } finally {
    refresh.disabled = false;
    refresh.textContent = "Atualizar";
  }
}

search.addEventListener("input", render);
filter.addEventListener("change", render);
multiple.addEventListener("change", render);
refresh.addEventListener("click", load);
$("#all-companies").addEventListener("click", (event) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const url = new URL(location.href);
  url.searchParams.delete("empresa");
  history.pushState(null, "", url);
  render();
  viewTitle.focus();
});
window.addEventListener("popstate", render);
init();
