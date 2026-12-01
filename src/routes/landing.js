// The public front page. Signed-in members keep landing on their dashboard.
const express = require('express');
const fs = require('fs');
const path = require('path');
const { cookies } = require('../auth');

const router = express.Router();
const template = fs.readFileSync(path.join(__dirname, '..', 'landing.html'), 'utf8');
const send = (req, res) => res.set('Cache-Control', 'no-cache').type('html')
  .send(req.lang === 'en' ? template.replace('<html lang="ar" dir="rtl"', '<html lang="en" dir="ltr"') : template);

// "/" shows it to first-time visitors only: someone whose session expired is still sent to the sign-in page
router.get('/', (req, res, next) => (!req.user && !cookies(req).sid ? send(req, res) : next()));
router.get('/welcome', send);

module.exports = router;
