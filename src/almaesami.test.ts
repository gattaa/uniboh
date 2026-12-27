import { test } from "node:test";
import assert from "node:assert/strict";

import { parseExamPlan, parseExamHistory, parseMessages, parseExamSessions, collapsedToggles } from "./almaesami.js";

// Synthetic fixture mirroring the AlmaEsami "Riepilogo Esami" grid structure.
// (Real student data is never committed.)
function planPage(rows: string): string {
  return `<html><body>
    <table class="iceDataTblOutline">
      <tr><th>Anno</th><th>Attività</th><th>Cds</th><th>Cfu</th><th>Stato</th><th></th></tr>
      ${rows}
    </table>
  </body></html>`;
}

function row(cells: string[]): string {
  return "<tr>" + cells.map((c) => `<td>${c}</td>`).join("") + "</tr>";
}

// Bare iceDataTblOutline grid (no header row) for the history/messages parsers.
function grid(rows: string): string {
  return `<html><body><table class="iceDataTblOutline">${rows}</table></body></html>`;
}

test("parseExamPlan extracts one entry per data row", () => {
  const html = planPage(
    row(["+", "1", "84276 - CELLULAR BIOLOGY", "6734", "10", "verbalizzato: 30 e lode", ""]) +
      row(["+", "2", "84252 - CHEMISTRY", "6734", "8", "", "prenota"])
  );
  const { entries } = parseExamPlan(html);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0], {
    year: "1",
    code: "84276",
    name: "CELLULAR BIOLOGY",
    cds: "6734",
    cfu: "10",
    status: "verbalizzato: 30 e lode",
    bookable: false,
    hasMessage: false
  });
});

test("parseExamPlan flags bookable rows via the prenota action", () => {
  const html = planPage(row(["+", "1", "84280 - MORPHOLOGY", "6734", "8", "", "prenota"]));
  const { entries } = parseExamPlan(html);
  assert.equal(entries[0].bookable, true);
});

test("parseExamPlan flags messages from a Leggi action or 'nuova comunicazione' status", () => {
  const viaAction = parseExamPlan(
    planPage(row(["+", "1", "84292 - CLERKSHIP", "6734", "1", "", "Leggi"]))
  ).entries[0];
  const viaStatus = parseExamPlan(
    planPage(row(["+", "1", "84292 - CLERKSHIP", "6734", "1", "nuova comunicazione", ""]))
  ).entries[0];
  assert.equal(viaAction.hasMessage, true);
  assert.equal(viaStatus.hasMessage, true);
});

test("parseExamPlan splits code/name on the first separator only", () => {
  // Name itself contains ' - '.
  const { entries } = parseExamPlan(
    planPage(row(["+", "1", "84292 - CLINICAL CLERKSHIP - BASIC LIFE SUPPORT", "6734", "1", "", ""]))
  );
  assert.equal(entries[0].code, "84292");
  assert.equal(entries[0].name, "CLINICAL CLERKSHIP - BASIC LIFE SUPPORT");
});

test("parseExamPlan throws a clear error on an SSO login bounce", () => {
  const bounce = '<html><body><form action="https://idp.unibo.it/adfs/ls/"><input name="SAMLRequest"></form></body></html>';
  assert.throws(() => parseExamPlan(bounce), /SSO login page|expired/i);
});

test("parseExamPlan throws when the grid is absent", () => {
  assert.throws(() => parseExamPlan("<html><body>no grid here</body></html>"), /iceDataTblOutline/);
});

test("parsers detect the session-expired page", () => {
  const expired = "<html><head><title>AlmaEsami - sessione scaduta</title></head><body>sessionExpired</body></html>";
  assert.throws(() => parseExamPlan(expired), /expired|scaduta/i);
  assert.throws(() => parseExamHistory(expired), /expired|scaduta/i);
  assert.throws(() => parseMessages(expired), /expired|scaduta/i);
});

test("parseExamHistory maps appello rows and extracts code/name/cds", () => {
  const html = grid(
    row([
      "04/02/2026 11:00",
      "84252 CHEMISTRY AND BIOCHEMISTRY (I.C.) (Cds. 6734)",
      "CALICETI CRISTIANA",
      "prova",
      "Scritto",
      "prenotato"
    ])
  );
  const { entries } = parseExamHistory(html);
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0], {
    datetime: "04/02/2026 11:00",
    code: "84252",
    name: "CHEMISTRY AND BIOCHEMISTRY (I.C.)",
    cds: "6734",
    teacher: "CALICETI CRISTIANA",
    type: "prova",
    mode: "Scritto",
    status: "prenotato"
  });
});

test("parseExamHistory tolerates a missing (Cds. …) suffix", () => {
  const { entries } = parseExamHistory(
    grid(row(["01/01/2025 00:00", "C0233 PHILOSOPHY OF MEDICINE", "ROSSI M", "prova", "Orale", "sostenuto"]))
  );
  assert.equal(entries[0].code, "C0233");
  assert.equal(entries[0].name, "PHILOSOPHY OF MEDICINE");
  assert.equal(entries[0].cds, "");
});

test("parseMessages maps subject, sender, date and appello reference", () => {
  const html = grid(
    row([
      "",
      "PELLERI MARIA CHIARA: 19/02/2026 09:30",
      "09/02/2026 14:45",
      "Exam date change",
      "D'UVA GABRIELE MATTEO",
      "Leggi",
      "Cancella"
    ])
  );
  const { messages } = parseMessages(html);
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0], {
    examRef: "PELLERI MARIA CHIARA: 19/02/2026 09:30",
    receivedAt: "09/02/2026 14:45",
    subject: "Exam date change",
    sender: "D'UVA GABRIELE MATTEO"
  });
});

test("parseMessages skips rows without a subject", () => {
  const { messages } = parseMessages(grid(row(["", "ref", "01/01/2026 00:00", "", "Sender", "Leggi", "Cancella"])));
  assert.equal(messages.length, 0);
});

// --- Exam sessions (the "+" expansion) ---
// Same markup as the live page (27 Dec 2026), with made-up exams, people and ids.

const PLAN_URL = "https://almaesami.unibo.it/almaesami/studenti/attivitaFormativaPiano-list.htm?execution=e1s2";
const PLAN = "/almaesami/studenti/attivitaFormativaPiano-list.htm?execution=e1s2&amp;";

const planRow = (toggle: string, activity: string, action = "") => `<tr class="evidenza">
  <td class="colonna">${toggle}</td><td class="colonna">2</td><td class="colonna">
    ${activity}
  </td><td class="colonna" title="MEDICINE">6734</td><td class="colonna">5</td><td class="colonna"></td><td class="colonna">${action}</td></tr>`;
const toggle = (sign: string, idx: number) => `<a href="${PLAN}_eventId=toggle&amp;idx=${idx}" class="button">${sign}</a>`;
const details = (rows: string) => `<tr class="riga1"><td></td><td colspan="6"><div><table><tbody>${rows}</tbody></table></div></td></tr>`;

const EXPANDED = `<html><body><table class="iceDataTblOutline"><thead><tr><th></th></tr></thead><tbody>
  ${planRow(`<span class="disabledbutton">+</span>`, "11111 - OLD EXAM")}
  ${planRow(toggle("-", 1), "22222 - BODY SYSTEMS (I.C.)", `<a href="messaggioStudente.htm" class="button">Leggi</a>`)}
  ${details(`<tr><td colspan="2">Elenco prove prenotate</td></tr>
    <tr><td title="[id. prova 9001 - id. iscritto 7001]">
      <div class="statoProvaPrenotata">
        prenotato - 1 SESSION- Physiology-Anatomy
      </div>
      <div class="dataProvaPrenotata"> 20/01/2027 ore 09:00 </div>
      <div class="noteProvaPrenotata"> <u>Note del docente</u>: Headcount on
        20 January 2027. </div>
    </td><td class="nowrap">
      <a href="${PLAN}_eventId=segnala&amp;transizione=ritira&amp;idx=1&amp;idxProva=0" class="button">Ritira</a>
    </td></tr>
    <tr><td title="[id. prova 9002 - id. iscritto 7002]">
      <div class="statoProvaPrenotata">prenotato - Anatomy - prova in itinere</div>
      <div class="dataProvaPrenotata">07/01/2027 ore 09:00</div>
    </td><td></td></tr>`)}
  ${details(`<tr><td colspan="2"><b>Elenco prove disponibili per l'attività formativa</b></td></tr>
    <tr class="riga1"><td>
        2 SESSION- Physiology-Anatomy

        ROSSI MARIO

        <br> 17/02/2027 ore 09:00 <br> Iscrizioni da 01/12/2026 a 10/02/2027 <br>&nbsp;
    </td><td><a href="${PLAN}_eventId=prenotaConProva&amp;idx=1&amp;idxProva=4" class="button">prenota</a></td></tr>
    <tr class="riga1"><td>
        Biochemistry (written exam) BIANCHI

        ROSSI MARIO

        <br> 22/03/2027 ore 08:45 <br> Iscrizioni da 01/02/2027 a 15/03/2027 <br>&nbsp;
    </td><td></td></tr>`)}
  <tr><td colspan="3"></td></tr>
  ${planRow(toggle("+", 2), "33333 - MICROBES", `<a href="${PLAN}_eventId=prenota&amp;idx=2" class="button">prenota</a>`)}
</tbody></table></body></html>`;

test("parseExamSessions reads booked sessions with id, title, time and notes", () => {
  const { booked } = parseExamSessions(EXPANDED, PLAN_URL);
  const activity = { code: "22222", name: "BODY SYSTEMS (I.C.)", cds: "6734", status: "prenotato" };
  assert.deepEqual(booked, [
    { ...activity, id: "9001", title: "1 SESSION- Physiology-Anatomy", start: "2027-01-20T09:00", notes: "Headcount on 20 January 2027." },
    { ...activity, id: "9002", title: "Anatomy - prova in itinere", start: "2027-01-07T09:00", notes: "" }
  ]);
});

test("parseExamSessions reads available sessions with teacher and booking window", () => {
  const { available } = parseExamSessions(EXPANDED, PLAN_URL);
  assert.equal(available.length, 2);
  assert.deepEqual(available[0], {
    code: "22222", name: "BODY SYSTEMS (I.C.)", cds: "6734",
    title: "2 SESSION- Physiology-Anatomy", teacher: "ROSSI MARIO", start: "2027-02-17T09:00",
    enrollmentOpens: "2026-12-01", enrollmentCloses: "2027-02-10", bookable: true
  });
  assert.equal(available[1].title, "Biochemistry (written exam) BIANCHI");
  assert.equal(available[1].bookable, false);
});

test("collapsedToggles only ever returns expand links, never booking or withdrawal", () => {
  const found = collapsedToggles(EXPANDED, PLAN_URL);
  assert.deepEqual([...found.keys()], ["2"]);
  assert.match(found.get("2")!, /_eventId=toggle&idx=2$/);
  const page = (href: string) => `<table class="iceDataTblOutline"><tr><td><a href="${href}">+</a></td></tr></table>`;
  for (const href of [
    `${PLAN}_eventId=segnala&amp;transizione=ritira&amp;idx=1&amp;idxProva=0`,
    `${PLAN}_eventId=prenota&amp;idx=2`,
    `${PLAN}_eventId=toggle&amp;idx=2&amp;transizione=ritira`,
    `${PLAN}_eventId=toggle&amp;_eventId=prenota&amp;idx=2`,
    "https://evil.example/almaesami/studenti/attivitaFormativaPiano-list.htm?execution=e1s1&_eventId=toggle&idx=2"
  ]) {
    assert.equal(collapsedToggles(page(href), PLAN_URL).size, 0, href);
  }
});

test("parseExamSessions throws on an expired session", () => {
  assert.throws(() => parseExamSessions("<title>AlmaEsami - sessione scaduta</title>"), /expired|scaduta/i);
});
