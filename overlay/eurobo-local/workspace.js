export async function listWorkspaces() {
  const response = await fetch("/api/companies", { cache: "no-store" });
  if (!response.ok) throw new Error("Paperclip retornou " + response.status);
  return (await response.json()).filter((company) => !company.archivedAt && company.issuePrefix);
}

export const workspacePath = (company) => "/" + encodeURIComponent(company.issuePrefix);
