// The public front page. Signed-in members keep landing on their dashboard.
const express = require('express');
const fs = require('fs');
const path = require('path');
const { cookies } = require('../auth');
const { appUrl } = require('../mail');

const router = express.Router();
const raw = fs.readFileSync(path.join(__dirname, '..', 'landing.html'), 'utf8');
let template = null; // link previews (LinkedIn, WhatsApp…) need absolute addresses: filled in on first use
const send = (req, res) => {
  template ??= raw.replaceAll('%BASE%', appUrl());
  res.set('Cache-Control', 'no-cache').type('html')
    .send(req.lang === 'en' ? template.replace('<html lang="ar" dir="rtl"', '<html lang="en" dir="ltr"') : template);
};

// search engines: the public pages only
router.get('/robots.txt', (req, res) => res.type('text/plain').send(`User-agent: *
Allow: /$
Allow: /welcome
Allow: /privacy
Allow: /static/
Disallow: /
`));
router.get('/favicon.ico', (req, res) => res.redirect(301, '/static/nawah-mark.png'));

// "/" shows it to first-time visitors only: someone whose session expired is still sent to the sign-in page
router.get('/', (req, res, next) => (!req.user && !cookies(req).sid ? send(req, res) : next()));
router.get('/welcome', send);

module.exports = router;
