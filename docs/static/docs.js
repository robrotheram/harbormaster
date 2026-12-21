for (const details of document.querySelectorAll("details[data-expand]")) {
  const desktop = window.matchMedia(details.dataset.expand);
  const update = () => {
    details.open = desktop.matches;
  };
  update();
  desktop.addEventListener("change", update);
}

const input = document.querySelector("#site-query");
const form = input.form;
const suggestions = document.querySelector("#suggestions");
const announcement = document.createElement("span");
announcement.className = "visually-hidden";
announcement.setAttribute("role", "status");
form.append(announcement);

let index;
let previewTimer;
function dismissSuggestions() {
  clearTimeout(previewTimer);
  previewTimer = undefined;
  suggestions.hidden = true;
  announcement.textContent = "";
}

function previewSearch() {
  dismissSuggestions();
  const query = input.value.trim();
  if (!query) return;

  const timer = setTimeout(async () => {
    const results = await findPages(query).catch(() => null);
    if (timer !== previewTimer) return; // The query changed or the user dismissed the preview.
    const matches = results?.slice(0, 5) ?? [];
    suggestions.replaceChildren();
    for (const result of matches) {
      const link = resultLink(result);
      if (result.heading) {
        const context = document.createElement("small");
        context.textContent = result.page.title;
        link.append(context);
      }
      suggestions.append(link);
    }
    if (matches.length) {
      announcement.textContent = `${matches.length} ${matches.length === 1 ? "suggestion" : "suggestions"}. Press Tab to browse or Enter to search.`;
    } else {
      const message = document.createElement("span");
      message.textContent = results ? "No results. Try a different search." : "Search is unavailable. Try again later.";
      suggestions.append(message);
      announcement.textContent = message.textContent;
    }
    suggestions.hidden = false;
  }, 120);
  previewTimer = timer;
}

input.addEventListener("input", previewSearch);
input.addEventListener("focus", previewSearch);
suggestions.addEventListener("click", dismissSuggestions);
function dismissOutside(event) {
  if (previewTimer !== undefined && !form.contains(event.target)) dismissSuggestions();
}
document.addEventListener("pointerdown", dismissOutside);
document.addEventListener("focusin", dismissOutside);
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === "Escape" && form.contains(event.target) && previewTimer !== undefined) {
    event.preventDefault();
    input.focus();
    dismissSuggestions();
  }
  if (event.key === "/" && !event.target.isContentEditable && !event.target.matches("input, textarea, select")) {
    event.preventDefault();
    input.focus();
    input.select();
  }
});

const resultsList = document.querySelector("#search-results");
if (resultsList) {
  const query = new URLSearchParams(window.location.search).get("q")?.trim() ?? "";
  input.value = query;
  if (query) {
    searchDocs(query);
  }
}

async function loadIndex() {
  const response = await fetch(form.dataset.indexUrl);
  if (!response.ok) throw new Error(`Search index returned ${response.status}`);
  return response.json();
}

async function findPages(query) {
  // Share a single request across keystrokes, but let a failed request be retried.
  index ??= loadIndex().catch((error) => {
    index = undefined;
    throw error;
  });
  const pages = await index;
  const terms = [...new Set(query.toLowerCase().split(/\s+/))];
  const includesTerms = (text) => {
    const lower = text.toLowerCase();
    return terms.every((term) => lower.includes(term));
  };
  const results = pages.flatMap((page) => {
    const inTitle = includesTerms(page.title);
    const heading = !inTitle && page.headings.find(({ title }) => includesTerms(title));
    if (!inTitle && !heading && !includesTerms(page.text)) return [];
    return [{ page, heading, rank: inTitle ? 3 : heading ? 2 : 1 }];
  });
  return results.sort((a, b) => b.rank - a.rank || a.page.title.localeCompare(b.page.title));
}

function resultLink({ page, heading }) {
  const link = document.createElement("a");
  link.href = heading ? `${page.url}#${heading.id}` : page.url;
  link.textContent = heading ? heading.title : page.title;
  return link;
}

async function searchDocs(query) {
  const status = document.querySelector("#search-status");
  status.textContent = "Searching the documentation…";

  try {
    const results = await findPages(query);
    const count = Math.min(results.length, 25);
    status.textContent = count
      ? `Showing ${count} of ${results.length} ${results.length === 1 ? "result" : "results"} for “${query}”.`
      : `No results for “${query}”. Try fewer words or a guide title.`;

    for (const result of results.slice(0, count)) {
      const item = document.createElement("li");
      const context = document.createElement("p");
      context.textContent = result.heading ? result.page.title : excerpt(result.page.text, query);
      item.append(resultLink(result), context);
      resultsList.append(item);
    }
  } catch {
    status.textContent = "Search is unavailable. Use the documentation index or try again.";
  }
}

function excerpt(text, query) {
  const lower = text.toLowerCase();
  const match = lower.indexOf(query.toLowerCase().split(/\s+/)[0]);
  const start = Math.max(match - 34, 0);
  const end = start + 155;
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

const themeSwitch = document.querySelector(".theme-switch");
const root = document.documentElement;
themeSwitch.hidden = false;
themeSwitch.setAttribute("aria-pressed", root.dataset.theme === "dark");
themeSwitch.addEventListener("click", () => {
  const dark = root.dataset.theme !== "dark";
  root.dataset.theme = dark ? "dark" : "light";
  themeSwitch.setAttribute("aria-pressed", dark);
  try {
    localStorage.setItem("docs-theme", root.dataset.theme);
  } catch {
    // The switch still works on this page when storage is disabled.
  }
});
