# Nutrition questionnaire invites

Staff email the nutrition questionnaire from Nutrition Plan Studio (find the patient by name, then "Email the questionnaire"). The email goes through Paubox and links to mybhw.com, where the patient signs in to open it.

## Netlify settings (names only; values live in Netlify)

CrewHQ (bhwcrewos):
- `PAUBOX_API_KEY`, `PAUBOX_FROM`: Paubox Email API sender.
- `NUTRITION_INVITE_SEND_ENABLED`: turns sending on.
- `NUTRITION_INVITE_TEST_RECIPIENTS`: where BHW0000 test invites go.
- `NUTRITION_INVITE_REAL_PATIENTS_ENABLED`: allows invites to real BHW#### patients.
- `NUTRITION_INVITE_CHECK_SECRET`: shared with mybhw.com so it can check a link.

mybhw.com (bhw-care-connect):
- `NUTRITION_INVITE_CHECK_SECRET`: same value as CrewHQ.
- `PATIENT_PORTAL_PILOT_ENABLED`: patient sign-in.

Functions read these at deploy time, so redeploy after changing one.

## Before a real patient's invite goes out
- The Patient Registry record has an email address, mybhw.com access approved, invited or active, and current consent.
- Staff preview the email and send only to the address the preview shows.
