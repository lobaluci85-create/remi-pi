// src/pages.js — Legal pages required for Pi Ecosystem Listing.
// Served at /privacy and /terms. Plain, honest, and accurate to what
// the app actually does: Pi username + uid, game statistics, nothing else.

const CONTACT_EMAIL = 'TheNakedBussines@gmail.com';
const APP_NAME = 'REMI 3,14';
const LAST_UPDATED = '18 July 2026';

const SHELL = (title, body) => `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · ${APP_NAME}</title>
<style>
  body{font-family:-apple-system,system-ui,sans-serif;background:#0e1730;color:#f6f3ea;
    max-width:720px;margin:0 auto;padding:24px 18px;line-height:1.6}
  h1{color:#f2c14e;font-size:26px} h2{color:#f2c14e;font-size:18px;margin-top:28px}
  a{color:#9a6bff} .muted{color:#b9c6e4;font-size:13px}
  .card{background:rgba(255,255,255,.05);border-radius:12px;padding:4px 16px;margin:14px 0}
</style></head>
<body>
<h1>${APP_NAME} — ${title}</h1>
<p class="muted">Last updated: ${LAST_UPDATED}</p>
${body}
<p class="muted" style="margin-top:36px">Contact: <a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a></p>
</body></html>`;

const PRIVACY = SHELL('Privacy Policy', `
<div class="card"><p><b>The short version:</b> we store your Pi username and your game
statistics. Nothing else. We don't sell data, we don't run trackers, and we can delete
your profile on request.</p></div>

<h2>1. What we collect</h2>
<p>When you sign in with your Pi account, the Pi Network SDK shares with us your
<b>Pi username</b> and a <b>user identifier (uid)</b>. As you play, we store your
<b>game statistics</b>: career points, hands played, wins, and earned badges.
Table scores during play are kept in server memory for the duration of the table.</p>

<h2>2. What we do NOT collect</h2>
<p>No email address, no phone number, no wallet address, no payment data, no location,
no contacts, no advertising identifiers. The app currently processes no payments of any
kind. We do not use analytics trackers or third-party advertising SDKs.</p>

<h2>3. How we use it</h2>
<p>Your username is shown at the table so other players know who they're playing with —
exactly as at a physical rummy table. Statistics power your career profile and badges.
That is the entire use.</p>

<h2>4. Where it lives</h2>
<p>Data is stored in a PostgreSQL database hosted on Railway (cloud infrastructure).
Access is restricted to the app itself. We keep it for as long as you use the app.</p>

<h2>5. Sharing</h2>
<p>We share data with no one. Other players can see only your username, your table
score, and your public career stats (points, hands, badges) — never anything else.</p>

<h2>6. Your rights</h2>
<p>You may request a copy or the deletion of your profile at any time by emailing us
from any address, mentioning your Pi username. Deletion removes your career profile
permanently.</p>

<h2>7. Children</h2>
<p>The app is intended for users who meet Pi Network's own age requirements.</p>

<h2>8. Changes</h2>
<p>If this policy changes, the date above changes with it. Material changes will be
announced in the app.</p>
`);

const TERMS = SHELL('Terms of Service', `
<div class="card"><p><b>The short version:</b> ${APP_NAME} is a free game of skill —
Romanian tile rummy. No real-money stakes, no gambling. Play fair, be decent at the
table, and enjoy.</p></div>

<h2>1. The service</h2>
<p>${APP_NAME} is a free, real-time multiplayer implementation of Romanian tile rummy
("Remi Etalat") available through the Pi Browser. Signing in with your Pi account is
optional for playing but required for career profiles and badges.</p>

<h2>2. No gambling</h2>
<p>The game involves no wagering, no entry fees, no prizes of monetary value, and no
Pi cryptocurrency transactions. Points and badges are for bragging rights only and
have no cash value and no exchangeability.</p>

<h2>3. Fair play</h2>
<p>The server deals the tiles, validates every move, and never reveals hidden tiles.
Attempting to exploit bugs, automate play, or interfere with the service may result in
suspension of your profile. Found a bug? Tell us instead — we fix fast.</p>

<h2>4. Conduct</h2>
<p>Treat other players as you would at a table in someone's home. Abusive behaviour
may lead to removal.</p>

<h2>5. Availability</h2>
<p>The service is provided "as is", free of charge, without warranties. We work hard to
keep tables running, but we may interrupt, update, or discontinue the service at any
time. Active table scores may be lost when the server restarts.</p>

<h2>6. Intellectual property</h2>
<p>The ${APP_NAME} name, logo, interface, and code are the property of the developer.
The rules of Romanian rummy belong, as they always have, to everyone's grandmother.</p>

<h2>7. Changes</h2>
<p>We may update these terms; the date above reflects the current version. Continued
use after changes means acceptance.</p>
`);

module.exports = { PRIVACY, TERMS, CONTACT_EMAIL };
