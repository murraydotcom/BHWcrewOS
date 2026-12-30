// lib/insurer-person.js: the patient's address, sex and Medicare number as an insurer has
// them, for staff to compare and add to the Patient Registry. Read only from an answer
// whose full name and birth date match, and never when any answer was about someone else.
const { personConfirmed } = require("./coverage-check");

const MBI = /^[1-9][AC-HJ-KM-NP-RT-Y][AC-HJ-KM-NP-RT-Y0-9][0-9][AC-HJ-KM-NP-RT-Y][AC-HJ-KM-NP-RT-Y0-9][0-9][AC-HJ-KM-NP-RT-Y][AC-HJ-KM-NP-RT-Y][0-9][0-9]$/;
const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
// Insurers send "12 SAMPLE ST NW". Compass letters stay in capitals.
const readable = (value) => clean(value) === clean(value).toUpperCase() ? clean(value).toLowerCase().replace(/(^|[\s-])([a-z])/g, (_m, gap, letter) => gap + letter.toUpperCase()).replace(/\b(Ne|Nw|Se|Sw|Po)\b/g, (word) => word.toUpperCase()) : clean(value);

function readPerson(data) {
  const person = data?.dependent?.name?.person || data?.dependent?.dateOfBirth ? data.dependent : data?.subscriber || {};
  const place = person.address || {}, zip = clean(place.postalCode).replace(/\D/g, "");
  const address = { address1: readable(place.addressLine1 || place.address1), address2: readable(place.addressLine2 || place.address2), city: readable(place.city), state: clean(place.state).toUpperCase(), postalCode: zip.length === 9 ? `${zip.slice(0, 5)}-${zip.slice(5)}` : zip };
  const sex = clean(person.gender).toUpperCase(), mbi = clean(person.additionalInformation?.mbi).replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  return {
    address: address.address1 && address.city && /^[A-Z]{2}$/.test(address.state) && /^\d{5}/.test(address.postalCode) ? address : null,
    gender: /^F(EMALE)?$/.test(sex) ? "Female" : /^M(ALE)?$/.test(sex) ? "Male" : "", medicareMbi: MBI.test(mbi) ? mbi : "",
  };
}

function insurerPerson(result, patient) {
  if ((result.checked || []).some((row) => row.state === "mismatch")) return null;
  const first = result.billFirst?.payerId, found = { from: "", address: null, gender: "", medicareMbi: "" };
  const answers = [...(result.answers || [])].sort((a, b) => (b.payerId === first) - (a.payerId === first));
  for (const { payer, data } of answers) {
    if (!personConfirmed(data, patient)) continue;
    const person = readPerson(data);
    for (const part of ["address", "gender", "medicareMbi"]) if (!found[part] && person[part]) { found[part] = person[part]; found.from ||= clean(payer); }
  }
  return found.from ? found : null;
}

module.exports = { insurerPerson };
