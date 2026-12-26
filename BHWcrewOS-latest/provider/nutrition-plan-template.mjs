// Fills nutrition-patient-plan-template.html. The template stays the single source for layout and wording:
// change the wording there, and the studio, a hand-filled copy and a Claude-filled copy all follow it.
//
// Marks in the template (they are HTML comments, so they are removed from the finished file):
//   MODULE: id ... END MODULE     kept when view.modules[id] is true
//   IF: name ... END IF           kept when the flag, list or text of that name has something in it
//   REPEAT: list ... END REPEAT   once per item in view.lists[list]
//   [[name: hint]]                replaced by the item's or the view's value; names ending in _html are not escaped
//   <tr data-avoid="..." data-n="...">  a food row; view.rowAllowed decides whether it stays

export const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const MODULE = /<!-- MODULE: (\w+)[^>]*?-->([\s\S]*?)<!-- END MODULE -->/g;
const IF = /<!-- IF: (\w+) -->([\s\S]*?)<!-- END IF -->/g;
const REPEAT = /<!-- REPEAT: (\w+) -->([\s\S]*?)<!-- END REPEAT -->/g;
const SLOT = /\[\[([a-z0-9_]+):([\s\S]*?)\]\]/g;
const ROW = /[ \t]*<tr data-avoid="([^"]*)" data-n="([^"]*)">([\s\S]*?)<\/tr>\n?/g;

const plain = (html) => html.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").trim();

export function readFoodRows(template) {
  const tables = {};
  for (const [, id, body] of template.matchAll(MODULE)) {
    const rows = [...body.matchAll(ROW)].map(([, avoid, n, cells]) => {
      const parts = [...cells.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => plain(m[1]));
      return { name: parts[0], serving: parts[1] || "", amount: n === "" ? null : Number(n), avoid: avoid.split(" ").filter(Boolean) };
    });
    if (rows.length) tables[id] = rows;
  }
  return tables;
}

export function fillTemplate(template, view) {
  const { modules = {}, lists = {}, text = {}, flags = {}, rowAllowed = () => true } = view;
  const skipped = {};
  const present = (name) => (name in flags ? Boolean(flags[name]) : Array.isArray(lists[name]) ? lists[name].length > 0 : Boolean(text[name]));
  const missing = new Set();
  const slot = (scope) => (whole, name) => {
    const value = scope && name in scope ? scope[name] : text[name];
    if (value === undefined || value === null) { missing.add(name); return ""; }
    return name.endsWith("_html") ? String(value) : escapeHtml(value);
  };

  let html = template.replace(MODULE, (whole, id, body) => {
    if (!modules[id]) return "";
    skipped[id] = [];
    return body.replace(ROW, (row, avoid, n, cells) => {
      const name = plain(cells.match(/<td[^>]*>([\s\S]*?)<\/td>/)[1]);
      if (rowAllowed({ name, avoid: avoid.split(" ").filter(Boolean), module: id })) return `      <tr>${cells}</tr>\n`;
      skipped[id].push(name);
      return "";
    });
  });
  for (const [id, names] of Object.entries(skipped)) if (!(`${id}_skip` in lists)) lists[`${id}_skip`] = names.map((food) => ({ food }));

  html = html.replace(IF, (whole, name, body) => (present(name) ? body : ""));
  html = html.replace(REPEAT, (whole, name, body) => (lists[name] || []).map((item) => body.replace(SLOT, slot(item)).trim()).join("\n    "));
  html = html.replace(/<!--[\s\S]*?-->/g, "");
  // A food table with every row left out goes with its box.
  html = html.replace(/[ \t]*<div class="wo[^"]*">(?:<h4>[^<]*<\/h4>)?\s*<table><thead>[\s\S]{0,400}?<\/thead><tbody>\s*<\/tbody><\/table>\s*<\/div>\n?/g, "");
  html = html.replace(SLOT, slot(null));

  html = html.replace(/^[ \t]*<a href="#(\w+)">[^<]*<\/a>\n/gm, (link, id) => (html.includes(`id="${id}"`) ? link : ""));
  html = html.replace(/<p class="navgrp">[^<]*<\/p>\n(?=\s*(<p class="navgrp">|<\/div>))/g, "");
  let count = 0;
  html = html.replace(/<span class="num">\d+<\/span>/g, () => `<span class="num">${String(++count).padStart(2, "0")}</span>`);
  html = html.replace(/\n[ \t]*\n[ \t]*\n+/g, "\n\n");
  return { html, missing: [...missing], skipped };
}
