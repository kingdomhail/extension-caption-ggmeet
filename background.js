/*!
 * Captions Recorder for Google Meet - Background
 * Copyright (c) 2026 Hải Lập Trình. All rights reserved.
 */
'use strict';

const SCHEDULE_KEY = 'meet_join_schedule';
const ALARM_NAME = 'meet-auto-join';
const JOIN_GRACE_MS = 10 * 60 * 1000;

function storageGet(keys) {
  return new Promise((resolve) => {
    chrome.storage.local.get(keys, (result) => resolve(result || {}));
  });
}

function storageSet(values) {
  return new Promise((resolve) => {
    chrome.storage.local.set(values, () => resolve());
  });
}

function roomIdFromUrl(urlString) {
  try {
    const url = new URL(urlString);
    if (url.hostname !== 'meet.google.com') return null;
    const segment = url.pathname.replace(/^\/+|\/+$/g, '').split('/')[0];
    if (!segment || ['landing', 'new', 'lookup', 'about'].includes(segment.toLowerCase())) return null;
    return segment;
  } catch {
    return null;
  }
}

function normalizeMeetUrl(urlString) {
  const roomId = roomIdFromUrl(urlString);
  return roomId ? `https://meet.google.com/${roomId}` : null;
}

async function readSchedule() {
  const stored = await storageGet([SCHEDULE_KEY]);
  return stored[SCHEDULE_KEY] || null;
}

async function writeSchedule(schedule) {
  await storageSet({ [SCHEDULE_KEY]: schedule });
}

async function clearJoinAlarm() {
  await chrome.alarms.clear(ALARM_NAME);
}

async function armJoinAlarm(joinAt) {
  await clearJoinAlarm();
  const when = Math.max(Date.now() + 500, Number(joinAt) || 0);
  await chrome.alarms.create(ALARM_NAME, { when });
}

function tabsQuery(query) {
  return new Promise((resolve) => {
    chrome.tabs.query(query, (tabs) => resolve(tabs || []));
  });
}

function tabsUpdate(tabId, props) {
  return new Promise((resolve) => {
    chrome.tabs.update(tabId, props, (tab) => resolve(tab || null));
  });
}

function tabsCreate(props) {
  return new Promise((resolve) => {
    chrome.tabs.create(props, (tab) => resolve(tab || null));
  });
}

function windowsUpdate(windowId) {
  return new Promise((resolve) => {
    chrome.windows.update(windowId, { focused: true }, () => resolve());
  });
}

async function openMeetLink(url) {
  const meetUrl = normalizeMeetUrl(url);
  if (!meetUrl) return false;

  const roomId = roomIdFromUrl(meetUrl);
  const tabs = await tabsQuery({ url: 'https://meet.google.com/*' });
  const existing = tabs.find((tab) => roomIdFromUrl(tab.url || '') === roomId);

  if (existing && existing.id != null) {
    await tabsUpdate(existing.id, { active: true, url: meetUrl });
    if (existing.windowId != null) await windowsUpdate(existing.windowId);
    return true;
  }

  await tabsCreate({ url: meetUrl, active: true });
  return true;
}

async function fireJoin(schedule) {
  if (!schedule || !schedule.url) return;
  const opened = await openMeetLink(schedule.url);
  const next = {
    ...schedule,
    running: false,
    firedAt: Date.now(),
    autoJoinUntil: Date.now() + JOIN_GRACE_MS,
    lastResult: opened ? 'opened' : 'failed'
  };
  await writeSchedule(next);
  await clearJoinAlarm();
}

async function restoreSchedule() {
  const schedule = await readSchedule();
  if (!schedule || !schedule.running || !schedule.joinAt) {
    await clearJoinAlarm();
    return;
  }

  const joinAt = Number(schedule.joinAt);
  const now = Date.now();
  if (joinAt <= now) {
    if (now - joinAt <= JOIN_GRACE_MS) {
      await fireJoin(schedule);
    } else {
      await writeSchedule({
        ...schedule,
        running: false,
        lastResult: 'missed'
      });
      await clearJoinAlarm();
    }
    return;
  }

  await armJoinAlarm(joinAt);
}

chrome.runtime.onInstalled.addListener(() => {
  restoreSchedule();
});

chrome.runtime.onStartup.addListener(() => {
  restoreSchedule();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (!alarm || alarm.name !== ALARM_NAME) return;
  readSchedule().then((schedule) => {
    if (!schedule || !schedule.running) return;
    return fireJoin(schedule);
  });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return;

  if (message.type === 'ARM_JOIN') {
    readSchedule().then(async (schedule) => {
      if (!schedule || !schedule.url || !schedule.joinAt) {
        sendResponse({ success: false, error: 'Save a Meet link and join time first.' });
        return;
      }
      const joinAt = Number(schedule.joinAt);
      if (joinAt <= Date.now()) {
        sendResponse({ success: false, error: 'Choose a join time in the future.' });
        return;
      }
      const next = {
        ...schedule,
        running: true,
        firedAt: null,
        autoJoinUntil: 0,
        lastResult: 'waiting'
      };
      await writeSchedule(next);
      await armJoinAlarm(joinAt);
      sendResponse({ success: true, schedule: next });
    });
    return true;
  }

  if (message.type === 'STOP_JOIN') {
    readSchedule().then(async (schedule) => {
      await clearJoinAlarm();
      const next = schedule
        ? { ...schedule, running: false, lastResult: 'stopped' }
        : null;
      if (next) await writeSchedule(next);
      sendResponse({ success: true, schedule: next });
    });
    return true;
  }
});

restoreSchedule();
