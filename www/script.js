// Register Service Worker for push notifications
if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(err => console.log('SW error', err));
}

// Initialize Capacitor Plugins lazily
function getCap() { return window.Capacitor; }
function isNative() {
    const c = getCap();
    if (!c) return false;
    if (typeof c.isNativePlatform === 'function' && c.isNativePlatform()) return true;
    if (c.isNative === true) return true;
    if (typeof c.getPlatform === 'function' && c.getPlatform() !== 'web') return true;
    if (c.platform && c.platform !== 'web') return true;
    return !!(c.Plugins && (c.Plugins.SystemAlarmPlugin || c.Plugins.LocalNotifications));
}
function getSysAlarm() {
    const c = getCap();
    if (!c) return null;
    if (c.Plugins && c.Plugins.SystemAlarmPlugin) return c.Plugins.SystemAlarmPlugin;
    return c.registerPlugin ? c.registerPlugin('SystemAlarmPlugin') : null;
}
function getLocalNotif() {
    const c = getCap();
    if (!c) return null;
    if (c.Plugins && c.Plugins.LocalNotifications) return c.Plugins.LocalNotifications;
    return c.registerPlugin ? c.registerPlugin('LocalNotifications') : null;
}

// Utility to format time as mm:ss
function formatTime(seconds) {
    const m = Math.floor(seconds / 60).toString().padStart(2, '0');
    const s = (seconds % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
}

// Utility to format Date as HH:MM
function formatHHMM(date) {
    return `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
}

// Utility to get current time as HH:MMh
function getCurrentTime() {
    return formatHHMM(new Date());
}

// Add hours to a specific date and format as HH:MMh
function addHoursToTime(baseDate, hoursToAdd) {
    if (!hoursToAdd || isNaN(hoursToAdd) || !baseDate) return '--:--';

    const futureTime = new Date(baseDate.getTime() + hoursToAdd * 60 * 60 * 1000);
    return formatHHMM(futureTime);
}

function formatLocalDateKey(date) {
    const y = date.getFullYear();
    const m = (date.getMonth() + 1).toString().padStart(2, '0');
    const d = date.getDate().toString().padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function shiftDateKey(dateKey, deltaDays) {
    const [y, m, d] = dateKey.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + deltaDays);
    return formatLocalDateKey(dt);
}

function inferDateKeyForTime(timeStr) {
    const now = new Date();
    if (!timeStr || timeStr === '--:--') return formatLocalDateKey(now);
    const [h] = timeStr.split(':').map(Number);
    if (h > now.getHours() + 12) {
        now.setDate(now.getDate() - 1);
    }
    return formatLocalDateKey(now);
}

function buildDateFromDayAndTime(dateKey, timeStr) {
    const key = dateKey || inferDateKeyForTime(timeStr);
    const [y, mo, d] = key.split('-').map(Number);
    const dt = new Date(y, mo - 1, d, 0, 0, 0, 0);
    if (timeStr && timeStr !== '--:--' && timeStr.includes(':')) {
        const [h, m] = timeStr.split(':').map(Number);
        dt.setHours(h, m, 0, 0);
    }
    return dt;
}

function getDiffSeconds(timeStr, dateKey = null) {
    if (timeStr === '--:--') return 0;
    const now = new Date();
    if (dateKey) {
        const manualDate = buildDateFromDayAndTime(dateKey, timeStr);
        return Math.floor((now.getTime() - manualDate.getTime()) / 1000);
    }
    const [h, m] = timeStr.split(':').map(Number);
    const manualDate = new Date();
    manualDate.setHours(h, m, 0, 0);

    let diffSeconds = Math.floor((now.getTime() - manualDate.getTime()) / 1000);
    if (diffSeconds < -12 * 3600) diffSeconds += 24 * 3600;
    else if (diffSeconds > 12 * 3600) diffSeconds -= 24 * 3600;

    return diffSeconds;
}

// State
let leftTimerInterval = null;
let leftSeconds = 0;
let leftStartMillis = null;
let leftStartDate = null; // Stores YYYY-MM-DD of left breast start
let rightTimerInterval = null;
let rightSeconds = 0;
let rightStartMillis = null;
let rightStartDate = null; // Stores YYYY-MM-DD of right breast start
let lastFeedingStartTime = null; // Stores the Date of the last play press
let countdownBaseTime = null; // Used for next feeding timer so it persists across sessions
let currentNotifId = 1;

let bottleMl = 0;
let isBottlePlaying = false;

const MIN_SECONDS_TO_KEEP = CONFIG.app.minSecondsToKeepTimer;

// DOM Elements
const btnLeft = document.getElementById('btn-left');
const timeLeft = document.getElementById('time-left');
const hourLeft = document.getElementById('hour-left');

const btnRight = document.getElementById('btn-right');
const timeRight = document.getElementById('time-right');
const hourRight = document.getElementById('hour-right');

const nextFeedingHours = document.getElementById('next-feeding-hours');
const nextFeedingMinutes = document.getElementById('next-feeding-minutes');
const nextFeedingTime = document.getElementById('next-feeding-time');

const btnDiaper = document.getElementById('btn-diaper');
const timeDiaper = document.getElementById('time-diaper');

const btnSleep = document.getElementById('btn-sleep');
const timeSleepStart = document.getElementById('time-sleep-start');
const timeSleepEnd = document.getElementById('time-sleep-end');

const svgPlay = '<svg viewBox="0 0 24 24" class="icon-play"><path d="M8 5v14l11-7z"/></svg>';
const svgPause = '<svg viewBox="0 0 24 24" class="icon-play"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>';

let countdownInterval = null;
let nextFeedingDate = null;
let alarmInterval = null;
let alarmTriggered = false;
let audioCtx = null;
let audioUnlocked = false;

// Trick to unlock audio on mobile browsers (Safari/Chrome)
async function unlockAudioContext() {
    if (audioUnlocked) return;

    if (!audioCtx) {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }

    if (audioCtx.state === 'suspended') {
        audioCtx.resume();
    }

    // Play a silent oscillator
    const osc = audioCtx.createOscillator();
    const gainNode = audioCtx.createGain();
    gainNode.gain.value = 0;
    osc.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    osc.start(0);
    osc.stop(0.1);

    audioUnlocked = true;

    // Solicitar permiso para notificaciones si aún no se ha preguntado
    if (isNative()) {
        const localNotif = getLocalNotif();
        if (localNotif) {
            try {
                await localNotif.requestPermissions();
                await localNotif.createChannel({
                    id: 'default',
                    name: 'Notificaciones Predeterminadas',
                    description: 'Canal principal para notificaciones de la app',
                    importance: 4,
                    visibility: 1
                });
            } catch (e) {
                console.error('Error creating notification channel/permissions:', e);
            }
        }
    } else if ('Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission();
    }
}

document.addEventListener('touchstart', unlockAudioContext, { once: true });
document.addEventListener('click', unlockAudioContext, { once: true });

function saveCurrentState() {
    const state = {
        leftSeconds,
        leftStartMillis: leftTimerInterval ? leftStartMillis : null,
        leftStartDate,
        rightSeconds,
        rightStartMillis: rightTimerInterval ? rightStartMillis : null,
        rightStartDate,
        hourLeft: hourLeft.textContent,
        hourRight: hourRight.textContent,
        timeDiaper: timeDiaper.textContent,
        timeSleepStart: timeSleepStart.textContent,
        timeSleepEnd: timeSleepEnd.textContent,
        lastFeedingStartTime: lastFeedingStartTime ? lastFeedingStartTime.getTime() : null,
        countdownBaseTime: countdownBaseTime ? countdownBaseTime.getTime() : null,
        currentNotifId: currentNotifId,
        nextFeedingHours: nextFeedingHours.value,
        nextFeedingMinutes: nextFeedingMinutes.value,
        leftHighlight: btnLeft.classList.contains('highlight-next'),
        rightHighlight: btnRight.classList.contains('highlight-next'),
        bottleMl: document.getElementById('ml-bottle').textContent,
        hourBottle: document.getElementById('hour-bottle').textContent
    };
    localStorage.setItem(CONFIG.storage.stateKey, JSON.stringify(state));
}

function loadCurrentState() {
    const saved = localStorage.getItem(CONFIG.storage.stateKey);
    if (!saved) return;

    try {
        const state = JSON.parse(saved);

        const maxNurseSeconds = CONFIG.app.maxNurseDurationMinutes * 60;
        leftSeconds = Math.min(state.leftSeconds || 0, maxNurseSeconds);
        rightSeconds = Math.min(state.rightSeconds || 0, maxNurseSeconds);

        if (state.hourLeft) hourLeft.textContent = state.hourLeft;
        if (state.hourRight) hourRight.textContent = state.hourRight;
        leftStartDate = state.leftStartDate || (state.leftStartMillis ? formatLocalDateKey(new Date(state.leftStartMillis)) : null);
        rightStartDate = state.rightStartDate || (state.rightStartMillis ? formatLocalDateKey(new Date(state.rightStartMillis)) : null);
        if (hourLeft.textContent === '--:--') leftStartDate = null;
        if (hourRight.textContent === '--:--') rightStartDate = null;
        if (state.timeDiaper) timeDiaper.textContent = state.timeDiaper;
        if (state.timeSleepStart) timeSleepStart.textContent = state.timeSleepStart;
        if (state.timeSleepEnd) timeSleepEnd.textContent = state.timeSleepEnd;
        if (state.hourBottle) document.getElementById('hour-bottle').textContent = state.hourBottle;

        if (state.bottleMl !== undefined && state.bottleMl !== '--') {
            bottleMl = parseInt(state.bottleMl) || 0;
            document.getElementById('ml-bottle').textContent = state.bottleMl;
        }

        if (state.lastFeedingStartTime) lastFeedingStartTime = new Date(state.lastFeedingStartTime);
        if (state.countdownBaseTime) countdownBaseTime = new Date(state.countdownBaseTime);
        if (state.currentNotifId) currentNotifId = state.currentNotifId;

        if (state.nextFeedingHours !== undefined) nextFeedingHours.value = state.nextFeedingHours;
        else nextFeedingHours.value = CONFIG.app.defaultNextFeedingHours;
        if (state.nextFeedingMinutes !== undefined) nextFeedingMinutes.value = state.nextFeedingMinutes;

        if (state.leftHighlight && CONFIG.app.highlightNextBreast) btnLeft.classList.add('highlight-next');
        else btnLeft.classList.remove('highlight-next');

        if (state.rightHighlight && CONFIG.app.highlightNextBreast) btnRight.classList.add('highlight-next');
        else btnRight.classList.remove('highlight-next');

        if (state.leftStartMillis) {
            leftStartMillis = state.leftStartMillis;
            leftSeconds = Math.floor((Date.now() - leftStartMillis) / 1000);
            if (leftSeconds >= maxNurseSeconds) {
                leftSeconds = maxNurseSeconds;
                timeLeft.textContent = formatTime(leftSeconds);
                saveCurrentState();
            } else {
                btnLeft.innerHTML = svgPause;
                timeLeft.textContent = leftSeconds < 0 ? '00:00' : formatTime(leftSeconds);
                leftTimerInterval = setInterval(() => {
                    leftSeconds = Math.floor((Date.now() - leftStartMillis) / 1000);
                    if (leftSeconds >= maxNurseSeconds) {
                        leftSeconds = maxNurseSeconds;
                        pauseLeftTimer();
                    }
                    timeLeft.textContent = leftSeconds < 0 ? '00:00' : formatTime(leftSeconds);
                    saveCurrentState();
                }, 1000);
            }
        } else {
            timeLeft.textContent = leftSeconds < 0 ? '00:00' : formatTime(leftSeconds);
        }

        if (state.rightStartMillis) {
            rightStartMillis = state.rightStartMillis;
            rightSeconds = Math.floor((Date.now() - rightStartMillis) / 1000);
            if (rightSeconds >= maxNurseSeconds) {
                rightSeconds = maxNurseSeconds;
                timeRight.textContent = formatTime(rightSeconds);
                saveCurrentState();
            } else {
                btnRight.innerHTML = svgPause;
                timeRight.textContent = rightSeconds < 0 ? '00:00' : formatTime(rightSeconds);
                rightTimerInterval = setInterval(() => {
                    rightSeconds = Math.floor((Date.now() - rightStartMillis) / 1000);
                    if (rightSeconds >= maxNurseSeconds) {
                        rightSeconds = maxNurseSeconds;
                        pauseRightTimer();
                    }
                    timeRight.textContent = rightSeconds < 0 ? '00:00' : formatTime(rightSeconds);
                    saveCurrentState();
                }, 1000);
            }
        } else {
            timeRight.textContent = rightSeconds < 0 ? '00:00' : formatTime(rightSeconds);
        }

        updateNextFeedingTime();
    } catch (e) {
        console.error("Failed to parse saved state", e);
    }
}

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveCurrentState();
});
window.addEventListener('beforeunload', saveCurrentState);

// Future time checker loop
setInterval(() => {
    if (hourLeft.textContent !== '--:--') {
        const diff = getDiffSeconds(hourLeft.textContent, leftStartDate);
        if (diff < 0) {
            hourLeft.parentElement.classList.add('future-time');
            if (!leftTimerInterval && leftSeconds <= 0) timeLeft.textContent = '00:00';
        } else {
            hourLeft.parentElement.classList.remove('future-time');
        }
    } else {
        hourLeft.parentElement.classList.remove('future-time');
    }

    if (hourRight.textContent !== '--:--') {
        const diff = getDiffSeconds(hourRight.textContent, rightStartDate);
        if (diff < 0) {
            hourRight.parentElement.classList.add('future-time');
            if (!rightTimerInterval && rightSeconds <= 0) timeRight.textContent = '00:00';
        } else {
            hourRight.parentElement.classList.remove('future-time');
        }
    } else {
        hourRight.parentElement.classList.remove('future-time');
    }

    const hourBottle = document.getElementById('hour-bottle');
    if (hourBottle && hourBottle.textContent !== '--:--') {
        const diff = getDiffSeconds(hourBottle.textContent);
        if (diff < 0) {
            hourBottle.parentElement.classList.add('future-time');
        } else {
            hourBottle.parentElement.classList.remove('future-time');
        }
    } else if (hourBottle) {
        hourBottle.parentElement.classList.remove('future-time');
    }
}, 1000);

function playAlarmBeep() {
    if (!audioCtx) {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (audioCtx.state === 'suspended') {
        audioCtx.resume();
    }

    const playBeep = (timeOffset) => {
        const osc = audioCtx.createOscillator();
        const gainNode = audioCtx.createGain();

        osc.connect(gainNode);
        gainNode.connect(audioCtx.destination);

        osc.type = 'sine';
        osc.frequency.setValueAtTime(CONFIG.alarm.frequencyHz, audioCtx.currentTime + timeOffset);

        gainNode.gain.setValueAtTime(0, audioCtx.currentTime + timeOffset);
        gainNode.gain.linearRampToValueAtTime(1, audioCtx.currentTime + timeOffset + 0.05);
        gainNode.gain.setValueAtTime(1, audioCtx.currentTime + timeOffset + 0.15);
        gainNode.gain.linearRampToValueAtTime(0, audioCtx.currentTime + timeOffset + 0.2);

        osc.start(audioCtx.currentTime + timeOffset);
        osc.stop(audioCtx.currentTime + timeOffset + 0.25);
    };

    playBeep(0);
    playBeep(0.3);
    playBeep(0.6);
}

function startAlarmLoop() {
    if (alarmInterval) return;

    alarmTriggered = true;
    nextFeedingTime.classList.add('alarm-ringing');

    let playedNativeSound = false;

    if (isNative()) {
        const sysAlarm = getSysAlarm();
        if (sysAlarm) {
            try {
                sysAlarm.playAlarmSound();
                playedNativeSound = true;
                alarmInterval = setInterval(() => { }, 1000);
            } catch (e) {
                console.error('Failed to play native sound', e);
            }
        }
    }

    if (!playedNativeSound) {
        playAlarmBeep();
        alarmInterval = setInterval(playAlarmBeep, CONFIG.alarm.repeatIntervalMs);
    }
    if (isNative()) {
        const localNotif = getLocalNotif();
        if (localNotif) {
            // Forzamos la notificación inmediata en caso de que la programada haya fallado o estemos en primer plano
            localNotif.schedule({
                notifications: [
                    {
                        title: getTranslation('notif_time_title'),
                        body: getTranslation('notif_time_body'),
                        id: currentNotifId + 10000,
                        channelId: 'default'
                    }
                ]
            }).catch(e => console.error("Error triggering immediate notif:", e));
        }
    } else if ('Notification' in window && Notification.permission === 'granted') {
        if (navigator.serviceWorker) {
            navigator.serviceWorker.ready.then(registration => {
                registration.showNotification(getTranslation('notif_time_title'), {
                    body: getTranslation('notif_time_body')
                });
            }).catch(() => {
                new Notification(getTranslation('notif_time_title'), { body: getTranslation('notif_time_body') });
            });
        } else {
            new Notification(getTranslation('notif_time_title'), { body: getTranslation('notif_time_body') });
        }
    }
}

function stopAlarm() {
    alarmTriggered = false;
    if (alarmInterval) {
        clearInterval(alarmInterval);
        alarmInterval = null;
    }

    if (isNative()) {
        const sysAlarm = getSysAlarm();
        if (sysAlarm) {
            sysAlarm.stopAlarmSound();
        }
        const localNotif = getLocalNotif();
        if (localNotif) {
            localNotif.cancel({ notifications: [{ id: currentNotifId }] }).catch(console.error);
        }
    }

    nextFeedingTime.classList.remove('alarm-ringing');
}

// Detener la alarma tocando el temporizador
nextFeedingTime.addEventListener('click', stopAlarm);

function updateNextFeedingTime() {
    const hStr = nextFeedingHours.value;
    const mStr = nextFeedingMinutes.value;
    const h = hStr !== '' ? parseFloat(hStr) : CONFIG.app.defaultNextFeedingHours;
    const m = mStr !== '' ? parseFloat(mStr) : 0;
    const totalHours = h + (m / 60);

    if (countdownBaseTime && !isNaN(totalHours)) {
        nextFeedingDate = new Date(countdownBaseTime.getTime() + totalHours * 60 * 60 * 1000);
        if (!countdownInterval) {
            countdownInterval = setInterval(renderCountdown, 1000);
        }

        if (isNative()) {
            const sysAlarm = getSysAlarm();
            if (sysAlarm) {
                sysAlarm.checkExactAlarmPermission().catch(e => console.error('Error checking alarm permission:', e));
            }

            const localNotif = getLocalNotif();
            if (localNotif) {
                currentNotifId = Math.floor(Math.random() * 1000000) + 1;
                saveCurrentState(); // Guardamos el nuevo ID para poder cancelarlo si cerramos la app

                localNotif.createChannel({ id: 'default', name: 'Default', importance: 4, visibility: 1 })
                    .then(() => {
                        if (nextFeedingDate.getTime() <= Date.now()) {
                            // Solo mostramos alerta para que el usuario sepa que está intentando probar una alarma en el pasado
                            // console.log("La alarma está en el pasado");
                        }
                        return localNotif.schedule({
                            notifications: [
                                {
                                    title: getTranslation('notif_time_title'),
                                    body: getTranslation('notif_time_body'),
                                    id: currentNotifId,
                                    schedule: { at: nextFeedingDate, allowWhileIdle: true },
                                    channelId: 'default'
                                }
                            ]
                        });
                    })
                    .then(() => {
                        // Solo mostramos alerta en desarrollo para diagnosticar
                        // alert("Alarma real programada para: " + nextFeedingDate.toLocaleTimeString());
                    }).catch(e => console.error('Error scheduling local notification:', e));
            }
        }

        renderCountdown();
    } else {
        nextFeedingDate = null;
        if (countdownInterval) {
            clearInterval(countdownInterval);
            countdownInterval = null;
        }

        if (isNative()) {
            const localNotif = getLocalNotif();
            if (localNotif) {
                localNotif.cancel({ notifications: [{ id: currentNotifId }] }).catch(e => console.error(e));
            }
        }

        nextFeedingTime.textContent = '--:--:--';
    }

    updatePlayButtonState();
    saveCurrentState();
}

function updatePlayButtonState() {
    const btnStartNextEl = document.getElementById('btn-start-next');
    if (!btnStartNextEl) return;
    
    if (appSettings.autoNextFeeding === false) {
        btnStartNextEl.style.display = 'flex';
        if (countdownBaseTime) {
            btnStartNextEl.disabled = true;
            btnStartNextEl.style.opacity = '0.5';
        } else {
            btnStartNextEl.disabled = false;
            btnStartNextEl.style.opacity = '1';
        }
    } else {
        btnStartNextEl.style.display = 'none';
    }
}

function renderCountdown() {
    if (!nextFeedingDate) return;
    const now = new Date();
    const diff = nextFeedingDate.getTime() - now.getTime();

    if (diff <= 0) {
        if (!alarmTriggered) {
            alarmTriggered = true;
            nextFeedingTime.classList.add('alarm-ringing');
            startAlarmLoop();
        }
    } else {
        alarmTriggered = false;
        stopAlarm();
    }

    const totalSeconds = diff <= 0 ? 0 : Math.floor(diff / 1000);
    const h = Math.floor(totalSeconds / 3600).toString().padStart(2, '0');
    const m = Math.floor((totalSeconds % 3600) / 60).toString().padStart(2, '0');
    const s = (totalSeconds % 60).toString().padStart(2, '0');
    nextFeedingTime.textContent = `${h}:${m}:${s}`;
}

function pauseLeftTimer(isSwap = false) {
    if (leftTimerInterval) {
        clearInterval(leftTimerInterval);
        leftTimerInterval = null;
        btnLeft.innerHTML = svgPlay;

        if (!isSwap && leftSeconds >= 0 && leftSeconds < MIN_SECONDS_TO_KEEP && appSettings.trackDurationQuantity !== false) {
            leftSeconds = 0;
            timeLeft.textContent = '00:00';
            hourLeft.textContent = '--:--';
            leftStartDate = null;
        }
        saveCurrentState();
    }
}

function pauseRightTimer(isSwap = false) {
    if (rightTimerInterval) {
        clearInterval(rightTimerInterval);
        rightTimerInterval = null;
        btnRight.innerHTML = svgPlay;

        if (!isSwap && rightSeconds >= 0 && rightSeconds < MIN_SECONDS_TO_KEEP && appSettings.trackDurationQuantity !== false) {
            rightSeconds = 0;
            timeRight.textContent = '00:00';
            hourRight.textContent = '--:--';
            rightStartDate = null;
        }
        saveCurrentState();
    }
}

// Left Button Logic
btnLeft.addEventListener('click', () => {
    btnLeft.classList.remove('highlight-next');
    if (appSettings.trackDurationQuantity === false) {
        const now = new Date();
        hourLeft.textContent = formatHHMM(now);
        leftStartDate = formatLocalDateKey(now);
        leftStartMillis = now.getTime();
        leftSeconds = 0;
        const hr = document.getElementById('hour-right').textContent;
        const hb = document.getElementById('hour-bottle');
        const hbText = hb ? hb.textContent : '--:--';
        if (hr === '--:--' && hbText === '--:--') {
            lastFeedingStartTime = now;
            if (appSettings.autoNextFeeding !== false) countdownBaseTime = now;
            updateNextFeedingTime();
        }
        saveCurrentState();
        return;
    }
    if (leftTimerInterval) {
        // Is playing, so pause it
        pauseLeftTimer();
    } else {
        // Start playing left, so pause right first
        pauseRightTimer();

        const hr = document.getElementById('hour-right').textContent;
        const hb = document.getElementById('hour-bottle');
        const hbText = hb ? hb.textContent : '--:--';
        if (hourLeft.textContent === '--:--' && hr === '--:--' && hbText === '--:--') {
            lastFeedingStartTime = null;
        }

        const now = new Date();
        const isStaleFeeding = lastFeedingStartTime && (now.getTime() - lastFeedingStartTime.getTime()) > 12 * 60 * 60 * 1000;
        if (hourLeft.textContent === '--:--') {
            hourLeft.textContent = formatHHMM(now);
            leftStartDate = formatLocalDateKey(now);
            if (!lastFeedingStartTime || isStaleFeeding) {
                lastFeedingStartTime = now;
                if (appSettings.autoNextFeeding !== false) countdownBaseTime = now;
            }
        } else if (leftSeconds <= 0) {
            if (!leftStartDate) leftStartDate = inferDateKeyForTime(hourLeft.textContent);
            leftSeconds = getDiffSeconds(hourLeft.textContent, leftStartDate);

            if (!lastFeedingStartTime || isStaleFeeding) {
                const manualDate = buildDateFromDayAndTime(leftStartDate, hourLeft.textContent);
                lastFeedingStartTime = manualDate;
                if (appSettings.autoNextFeeding !== false) countdownBaseTime = manualDate;
            }
        } else {
            if (!leftStartDate) leftStartDate = inferDateKeyForTime(hourLeft.textContent);
            if (!lastFeedingStartTime || isStaleFeeding) {
                lastFeedingStartTime = now;
                if (appSettings.autoNextFeeding !== false) countdownBaseTime = now;
            }
        }

        updateNextFeedingTime(); // Update calculation based on new start time

        const maxNurseSeconds = CONFIG.app.maxNurseDurationMinutes * 60;
        if (leftSeconds >= maxNurseSeconds) {
            leftSeconds = maxNurseSeconds;
            timeLeft.textContent = formatTime(leftSeconds);
            saveCurrentState();
            return;
        }

        btnLeft.innerHTML = svgPause;
        leftStartMillis = Date.now() - leftSeconds * 1000;
        leftTimerInterval = setInterval(() => {
            leftSeconds = Math.floor((Date.now() - leftStartMillis) / 1000);
            if (leftSeconds >= maxNurseSeconds) {
                leftSeconds = maxNurseSeconds;
                pauseLeftTimer();
            }
            timeLeft.textContent = leftSeconds < 0 ? '00:00' : formatTime(leftSeconds);
            saveCurrentState();
        }, 1000);
    }
});

// Right Button Logic
btnRight.addEventListener('click', () => {
    btnRight.classList.remove('highlight-next');
    if (appSettings.trackDurationQuantity === false) {
        const now = new Date();
        hourRight.textContent = formatHHMM(now);
        rightStartDate = formatLocalDateKey(now);
        rightStartMillis = now.getTime();
        rightSeconds = 0;
        const hl = document.getElementById('hour-left').textContent;
        const hb = document.getElementById('hour-bottle');
        const hbText = hb ? hb.textContent : '--:--';
        if (hl === '--:--' && hbText === '--:--') {
            lastFeedingStartTime = now;
            if (appSettings.autoNextFeeding !== false) countdownBaseTime = now;
            updateNextFeedingTime();
        }
        saveCurrentState();
        return;
    }
    if (rightTimerInterval) {
        // Is playing, so pause it
        pauseRightTimer();
    } else {
        // Start playing right, so pause left first
        pauseLeftTimer();

        const hl = document.getElementById('hour-left').textContent;
        const hb = document.getElementById('hour-bottle');
        const hbText = hb ? hb.textContent : '--:--';
        if (hl === '--:--' && hourRight.textContent === '--:--' && hbText === '--:--') {
            lastFeedingStartTime = null;
        }

        const now = new Date();
        const isStaleFeeding = lastFeedingStartTime && (now.getTime() - lastFeedingStartTime.getTime()) > 12 * 60 * 60 * 1000;
        if (hourRight.textContent === '--:--') {
            hourRight.textContent = formatHHMM(now);
            rightStartDate = formatLocalDateKey(now);
            if (!lastFeedingStartTime || isStaleFeeding) {
                lastFeedingStartTime = now;
                if (appSettings.autoNextFeeding !== false) countdownBaseTime = now;
            }
        } else if (rightSeconds <= 0) {
            if (!rightStartDate) rightStartDate = inferDateKeyForTime(hourRight.textContent);
            rightSeconds = getDiffSeconds(hourRight.textContent, rightStartDate);

            if (!lastFeedingStartTime || isStaleFeeding) {
                const manualDate = buildDateFromDayAndTime(rightStartDate, hourRight.textContent);
                lastFeedingStartTime = manualDate;
                if (appSettings.autoNextFeeding !== false) countdownBaseTime = manualDate;
            }
        } else {
            if (!rightStartDate) rightStartDate = inferDateKeyForTime(hourRight.textContent);
            if (!lastFeedingStartTime || isStaleFeeding) {
                lastFeedingStartTime = now;
                if (appSettings.autoNextFeeding !== false) countdownBaseTime = now;
            }
        }

        updateNextFeedingTime(); // Update calculation based on new start time

        const maxNurseSeconds = CONFIG.app.maxNurseDurationMinutes * 60;
        if (rightSeconds >= maxNurseSeconds) {
            rightSeconds = maxNurseSeconds;
            timeRight.textContent = formatTime(rightSeconds);
            saveCurrentState();
            return;
        }

        btnRight.innerHTML = svgPause;
        rightStartMillis = Date.now() - rightSeconds * 1000;
        rightTimerInterval = setInterval(() => {
            rightSeconds = Math.floor((Date.now() - rightStartMillis) / 1000);
            if (rightSeconds >= maxNurseSeconds) {
                rightSeconds = maxNurseSeconds;
                pauseRightTimer();
            }
            timeRight.textContent = rightSeconds < 0 ? '00:00' : formatTime(rightSeconds);
            saveCurrentState();
        }, 1000);
    }
});

// Reset logic
window.resetLeft = function(e) {
    if (e) e.stopPropagation();
    pauseLeftTimer();
    leftSeconds = 0;
    leftStartDate = null;
    timeLeft.textContent = '00:00';
    hourLeft.textContent = '--:--';

    const hr = document.getElementById('hour-right').textContent;
    const hb = document.getElementById('hour-bottle');
    const hbText = hb ? hb.textContent : '--:--';
    if (hr === '--:--' && hbText === '--:--') {
        lastFeedingStartTime = null;
    }

    saveCurrentState();
};

window.resetRight = function(e) {
    if (e) e.stopPropagation();
    pauseRightTimer();
    rightSeconds = 0;
    rightStartDate = null;
    timeRight.textContent = '00:00';
    hourRight.textContent = '--:--';

    const hl = document.getElementById('hour-left').textContent;
    const hb = document.getElementById('hour-bottle');
    const hbText = hb ? hb.textContent : '--:--';
    if (hl === '--:--' && hbText === '--:--') {
        lastFeedingStartTime = null;
    }

    saveCurrentState();
};

// Swap logic
const btnSwap = document.getElementById('btn-swap');
btnSwap.addEventListener('click', () => {
    const leftWasPlaying = !!leftTimerInterval;
    const rightWasPlaying = !!rightTimerInterval;

    pauseLeftTimer(true);
    pauseRightTimer(true);

    // Swap seconds
    const tempSeconds = leftSeconds;
    leftSeconds = rightSeconds;
    rightSeconds = tempSeconds;

    timeLeft.textContent = leftSeconds < 0 ? '00:00' : formatTime(leftSeconds);
    timeRight.textContent = rightSeconds < 0 ? '00:00' : formatTime(rightSeconds);

    // Swap hours and start dates
    const tempHour = hourLeft.textContent;
    hourLeft.textContent = hourRight.textContent;
    hourRight.textContent = tempHour;

    const tempDate = leftStartDate;
    leftStartDate = rightStartDate;
    rightStartDate = tempDate;

    // Resume appropriately
    if (leftWasPlaying) {
        btnRight.innerHTML = svgPause;
        rightStartMillis = Date.now() - rightSeconds * 1000;
        rightTimerInterval = setInterval(() => {
            rightSeconds = Math.floor((Date.now() - rightStartMillis) / 1000);
            if (rightSeconds >= CONFIG.app.maxNurseDurationMinutes * 60) {
                rightSeconds = CONFIG.app.maxNurseDurationMinutes * 60;
                pauseRightTimer();
            }
            timeRight.textContent = rightSeconds < 0 ? '00:00' : formatTime(rightSeconds);
            saveCurrentState();
        }, 1000);
    } else if (rightWasPlaying) {
        btnLeft.innerHTML = svgPause;
        leftStartMillis = Date.now() - leftSeconds * 1000;
        leftTimerInterval = setInterval(() => {
            leftSeconds = Math.floor((Date.now() - leftStartMillis) / 1000);
            if (leftSeconds >= CONFIG.app.maxNurseDurationMinutes * 60) {
                leftSeconds = CONFIG.app.maxNurseDurationMinutes * 60;
                pauseLeftTimer();
            }
            timeLeft.textContent = leftSeconds < 0 ? '00:00' : formatTime(leftSeconds);
            saveCurrentState();
        }, 1000);
    }

    // Swap highlights if applicable
    const leftHasHighlight = btnLeft.classList.contains('highlight-next');
    const rightHasHighlight = btnRight.classList.contains('highlight-next');

    if (CONFIG.app.highlightNextBreast) {
        if (leftHasHighlight) {
            btnLeft.classList.remove('highlight-next');
            btnRight.classList.add('highlight-next');
        } else if (rightHasHighlight) {
            btnRight.classList.remove('highlight-next');
            btnLeft.classList.add('highlight-next');
        }
    } else {
        btnLeft.classList.remove('highlight-next');
        btnRight.classList.remove('highlight-next');
    }
    saveCurrentState();
});

// --- Bottle Logic ---
const btnBottle = document.getElementById('btn-bottle');
const mlBottle = document.getElementById('ml-bottle');
const hourBottle = document.getElementById('hour-bottle');

const mlModal = document.getElementById('ml-modal');
const modalMlInput = document.getElementById('modal-ml-input');
const mlCancel = document.getElementById('ml-cancel');
const mlSave = document.getElementById('ml-save');

modalMlInput.addEventListener('focus', function () { this.select(); });
modalMlInput.addEventListener('input', function () {
    const max = CONFIG.app.maxBottleQuantityMl;
    if (this.value !== '' && parseInt(this.value) > max) {
        this.value = max;
    }
});

function openMlModal() {
    modalMlInput.value = bottleMl > 0 ? bottleMl : '';
    mlModal.classList.add('active');
}

btnBottle.addEventListener('click', () => {
    if (appSettings.trackDurationQuantity === false) {
        const now = new Date();
        const hourBottle = document.getElementById('hour-bottle');
        hourBottle.textContent = formatHHMM(now);
        bottleMl = 0;
        isBottlePlaying = true;
        const hl = document.getElementById('hour-left').textContent;
        const hr = document.getElementById('hour-right').textContent;
        if (hl === '--:--' && hr === '--:--') {
            lastFeedingStartTime = now;
            if (appSettings.autoNextFeeding !== false) countdownBaseTime = now;
            updateNextFeedingTime();
        }
        saveCurrentState();
        return;
    }
    if (isBottlePlaying) {
        openMlModal();
    } else {
        pauseLeftTimer();
        pauseRightTimer();

        const hl = document.getElementById('hour-left').textContent;
        const hr = document.getElementById('hour-right').textContent;
        if (hl === '--:--' && hr === '--:--' && hourBottle.textContent === '--:--') {
            lastFeedingStartTime = null;
        }

        const now = new Date();
        if (hourBottle.textContent === '--:--') {
            hourBottle.textContent = formatHHMM(now);
            if (!lastFeedingStartTime) {
                lastFeedingStartTime = now;
                if (appSettings.autoNextFeeding !== false) countdownBaseTime = now;
            }
        }

        if (!lastFeedingStartTime) {
            const [h, m] = hourBottle.textContent.split(':');
            const manualDate = new Date();
            manualDate.setHours(parseInt(h, 10), parseInt(m, 10), 0, 0);
            lastFeedingStartTime = manualDate;
            if (appSettings.autoNextFeeding !== false) countdownBaseTime = manualDate;
        }

        updateNextFeedingTime();

        btnBottle.innerHTML = svgPause;
        isBottlePlaying = true;
        saveCurrentState();
    }
});

mlCancel.addEventListener('click', () => {
    mlModal.classList.remove('active');
    if (isBottlePlaying) {
        btnBottle.innerHTML = svgPlay;
        isBottlePlaying = false;
        saveCurrentState();
    }
});

mlSave.addEventListener('click', () => {
    const val = parseInt(modalMlInput.value);
    if (!isNaN(val) && val > 0) {
        bottleMl = val;
        mlBottle.textContent = bottleMl;
    } else {
        bottleMl = 0;
        mlBottle.textContent = '--';
    }

    btnBottle.innerHTML = svgPlay;
    isBottlePlaying = false;

    mlModal.classList.remove('active');
    saveCurrentState();
});

mlModal.addEventListener('click', (e) => {
    if (e.target === mlModal) {
        mlCancel.click();
    }
});

// Next feeding input logic
nextFeedingHours.addEventListener('input', updateNextFeedingTime);
nextFeedingMinutes.addEventListener('input', updateNextFeedingTime);
nextFeedingHours.addEventListener('focus', function () { this.select(); });
nextFeedingMinutes.addEventListener('focus', function () { this.select(); });

const durationModal = document.getElementById('duration-modal');
const durationCancel = document.getElementById('duration-cancel');
const durationSave = document.getElementById('duration-save');

durationCancel.addEventListener('click', () => {
    durationModal.classList.remove('active');
});

durationSave.addEventListener('click', () => {
    const h = document.getElementById('modal-duration-hour').value.padStart(2, '0');
    const m = document.getElementById('modal-duration-minute').value.padStart(2, '0');
    durationSleepDisplay.textContent = `${h}:${m}`;
    durationModal.classList.remove('active');
    saveCurrentState();
});

durationModal.addEventListener('click', (e) => {
    if (e.target === durationModal) {
        durationCancel.click();
    }
});

const btnRegistrar = document.getElementById('btn-registrar');

// Diaper Action
btnDiaper.addEventListener('click', () => {
    const now = new Date();
    timeDiaper.textContent = formatHHMM(now);
    saveCurrentState();
});

// Sleep Action
btnSleep.addEventListener('click', () => {
    const now = new Date();
    if (timeSleepStart.textContent === '--:--' || (timeSleepStart.textContent !== '--:--' && timeSleepEnd.textContent !== '--:--')) {
        timeSleepStart.textContent = formatHHMM(now);
        timeSleepEnd.textContent = '--:--';
    } else {
        timeSleepEnd.textContent = formatHHMM(now);
    }
    saveCurrentState();
});

const MERGE_WINDOW_MINUTES = CONFIG.app.mergeWindowMinutes;
let pendingSessionData = null;
let mergeContext = 'main';

const mergeModal = document.getElementById('merge-modal');
const btnMergeConfirm = document.getElementById('merge-confirm');
const btnMergeCancel = document.getElementById('merge-cancel');

function closeMergeModal() {
    mergeModal.classList.remove('active');
}

btnMergeCancel.addEventListener('click', () => {
    if (pendingSessionData) {
        if (mergeContext === 'manual' || mergeContext === 'edit') saveManualMerge(pendingSessionData, false);
        else if (mergeContext === 'main') {
            pipelineStateCache.mergeBreastEvents = false;
            const state = pipelineStateCache;
            const sess = pendingSessionData;
            pipelineStateCache = null;
            pendingSessionData = null;
            proceedToStep3(state, sess);
        } else saveAndResetSession(pendingSessionData, false);
        if (mergeContext !== 'main') pendingSessionData = null;
    }
    closeMergeModal();
});

btnMergeConfirm.addEventListener('click', () => {
    if (pendingSessionData) {
        if (mergeContext === 'manual' || mergeContext === 'edit') saveManualMerge(pendingSessionData, true);
        else if (mergeContext === 'main') {
            pipelineStateCache.mergeBreastEvents = true;
            const state = pipelineStateCache;
            const sess = pendingSessionData;
            pipelineStateCache = null;
            pendingSessionData = null;
            proceedToStep3(state, sess);
        } else saveAndResetSession(pendingSessionData, true);
        if (mergeContext !== 'main') pendingSessionData = null;
    }
    closeMergeModal();
});



function checkOverlap(history, ignoreDateStr, ignoreKey, eventType, startStr, durationSeconds, compareDate) {
    if (!startStr) return false;
    const s1 = new Date(compareDate || new Date());
    const [h1, m1] = startStr.split(':').map(Number);
    s1.setHours(h1, m1, 0, 0);
    const end1 = new Date(s1.getTime() + (durationSeconds || 0) * 1000);
    end1.setSeconds(0, 0);

    for (const session of history) {
        const checkType = (type, data) => {
            // ONLY check against conflicting types
            if (eventType === 'left' || eventType === 'right') {
                if (type !== 'left' && type !== 'right') return false;
            } else if (eventType === 'bottle') {
                if (type !== 'bottle') return false;
            } else if (eventType === 'sleep') {
                if (type !== 'sleep') return false;
            } else if (eventType === 'diaper') {
                if (type !== 'diaper') return false;
            }

            if (ignoreDateStr && session.date === ignoreDateStr && type === ignoreKey) return false;
            
            if (type === 'diaper') {
                if (!data) return false;
                let tStr = typeof data === 'string' ? data : (data.time || data.poop || data.pee);
                if (!tStr) return false;
                const s2 = new Date(session.date);
                const [h2, m2] = tStr.split(':').map(Number);
                s2.setHours(h2, m2, 0, 0);
                if (s1.getTime() === s2.getTime()) return true;
                return false;
            }

            if (!data || !data.startTime) return false;
            const s2 = new Date(session.date);
            const [h2, m2] = data.startTime.split(':').map(Number);
            s2.setHours(h2, m2, 0, 0);
            let dur2 = 0;
            if (type === 'left' || type === 'right') dur2 = data.durationSeconds || 0;
            if (type === 'sleep') {
                if (data.durationStr && data.durationStr !== '--:--') {
                    const [dh, dm] = data.durationStr.split(':').map(Number);
                    dur2 = (dh * 3600) + (dm * 60);
                }
            }
            const end2 = new Date(s2.getTime() + dur2 * 1000);
            end2.setSeconds(0, 0);

            if (s1 < end2 && s2 < end1) return true;
            if (s1.getTime() === s2.getTime()) return true;
            return false;
        };

        if ((eventType === 'left' || eventType === 'right') && (checkType('left', session.left) || checkType('right', session.right))) return true;
        if (eventType === 'bottle' && checkType('bottle', session.bottle)) return true;
        if (eventType === 'sleep' && checkType('sleep', session.sleep)) return true;
        if (eventType === 'diaper' && checkType('diaper', session.diapers)) return true;
    }
    return false;
}

function saveManualMerge(sessionData, merge) {
    let history = JSON.parse(localStorage.getItem(CONFIG.storage.historyKey)) || [];

    if (merge && sessionData.targetSessionId) {
        const idx = history.findIndex(s => s.date === sessionData.targetSessionId);
        if (idx !== -1) {
            let lastRecord = history[idx];
            if (sessionData.left) {
                if (!lastRecord.left) lastRecord.left = {};
                lastRecord.left.durationSeconds = (lastRecord.left.durationSeconds || 0) + (sessionData.left.durationSeconds || 0);
                if (!lastRecord.left.startTime && sessionData.left.startTime) lastRecord.left.startTime = sessionData.left.startTime;
                if (sessionData.left.note) lastRecord.left.note = sessionData.left.note;
            }
            if (sessionData.right) {
                if (!lastRecord.right) lastRecord.right = {};
                lastRecord.right.durationSeconds = (lastRecord.right.durationSeconds || 0) + (sessionData.right.durationSeconds || 0);
                if (!lastRecord.right.startTime && sessionData.right.startTime) lastRecord.right.startTime = sessionData.right.startTime;
                if (sessionData.right.note) lastRecord.right.note = sessionData.right.note;
            }
            if (sessionData.bottle) {
                lastRecord.bottle = lastRecord.bottle || { ml: 0, startTime: null };
                lastRecord.bottle.ml += (sessionData.bottle.ml || 0);
                if (!lastRecord.bottle.startTime && sessionData.bottle.startTime) lastRecord.bottle.startTime = sessionData.bottle.startTime;
                if (sessionData.bottle.note) lastRecord.bottle.note = sessionData.bottle.note;
            }
            if (sessionData.diapers) lastRecord.diapers = sessionData.diapers;
            if (sessionData.sleep) lastRecord.sleep = sessionData.sleep;
            history[idx] = lastRecord;
            
            if (sessionData.isEdit && sessionData.id !== sessionData.targetSessionId) {
                const oldIdx = history.findIndex(s => s.date === sessionData.id);
                if (oldIdx !== -1) {
                    delete history[oldIdx][sessionData.editKey === 'diaper' ? 'diapers' : (sessionData.editKey === 'sleep' ? 'sleep' : sessionData.editKey)];
                    if (!history[oldIdx].left?.startTime && !history[oldIdx].right?.startTime && !history[oldIdx].bottle?.startTime && !history[oldIdx].diapers && !history[oldIdx].sleep) {
                        history.splice(oldIdx, 1);
                    }
                }
            }
        } else {
            history.push(sessionData.fullSession || sessionData);
        }
    } else {
        if (sessionData.isEdit) {
            const idx = history.findIndex(s => s.date === sessionData.id);
            if (idx !== -1) history[idx] = sessionData.fullSession;
            else history.push(sessionData.fullSession);
        } else {
            history.push(sessionData);
        }
    }

    history = performAutoSplit(history);
    localStorage.setItem(CONFIG.storage.historyKey, JSON.stringify(history));
    recalculateNextFeedingFromHistory(history);
    renderHistory();
    closeEditModal();
}

function performAutoSplit(history) {
    const newHistory = [];
    for (const session of history) {
        const events = [];
        if (session.left && session.left.startTime) events.push({ type: 'left', data: session.left });
        if (session.right && session.right.startTime) events.push({ type: 'right', data: session.right });
        if (session.bottle && session.bottle.startTime) events.push({ type: 'bottle', data: session.bottle });
        if (session.diapers) events.push({ type: 'diaper', data: session.diapers });
        if (session.sleep && session.sleep.startTime) events.push({ type: 'sleep', data: session.sleep });

        if (events.length <= 1) {
            newHistory.push(session);
            continue;
        }

        events.forEach(ev => {
            let timeStr = ev.type === 'diaper' ? (typeof ev.data === 'string' ? ev.data : ev.data.time) : ev.data.startTime;
            const d = new Date(session.date);
            if (timeStr && timeStr.includes(':')) {
                const [h, m] = timeStr.split(':').map(Number);
                d.setHours(h, m, 0, 0);
            }
            ev.dateObj = d;
        });

        events.sort((a, b) => a.dateObj - b.dateObj);

        let currentGroup = [];
        const groups = [currentGroup];
        for (let i = 0; i < events.length; i++) {
            if (currentGroup.length === 0) {
                currentGroup.push(events[i]);
            } else {
                const lastEvent = currentGroup[currentGroup.length - 1];
                let diffMins = Math.abs((events[i].dateObj - lastEvent.dateObj) / (1000 * 60));
                if (diffMins > 12 * 60) diffMins = 24 * 60 - diffMins; 
                
                if (diffMins > CONFIG.app.mergeWindowMinutes) {
                    currentGroup = [events[i]];
                    groups.push(currentGroup);
                } else {
                    currentGroup.push(events[i]);
                }
            }
        }

        if (groups.length === 1) {
            newHistory.push(session);
        } else {
            groups.forEach(group => {
                const newSess = { date: group[0].dateObj.toISOString() };
                group.forEach(ev => {
                    newSess[ev.type === 'diaper' ? 'diapers' : ev.type] = ev.data;
                });
                newHistory.push(newSess);
            });
        }
    }
    
    deduplicateHistoryDates(newHistory);
    newHistory.sort((a, b) => new Date(a.date) - new Date(b.date));
    return newHistory;
}


// Cache temporal para pasar variables de estado del pipeline entre event listeners
let pipelineStateCache = null;

// Botones del sleep-missing-modal
document.getElementById('sleep-missing-save').addEventListener('click', () => {
    document.getElementById('sleep-missing-modal').classList.remove('active');
    pipelineStateCache.createNewSleepEvent = true;
    const oldCache = pipelineStateCache;
    const sess = pendingSessionData;
    pipelineStateCache = null;
    pendingSessionData = null;
    proceedToStep3(oldCache, sess);
});

document.getElementById('sleep-missing-cancel').addEventListener('click', () => {
    document.getElementById('sleep-missing-modal').classList.remove('active');
    pipelineStateCache = null;
    pendingSessionData = null;
});

// Botones del sleep-update-modal
const btnSleepUpdateSave = document.getElementById('sleep-update-save');
if (btnSleepUpdateSave) {
    btnSleepUpdateSave.addEventListener('click', () => {
        document.getElementById('sleep-update-modal').classList.remove('active');
        const history = JSON.parse(localStorage.getItem(CONFIG.storage.historyKey)) || [];
        for (let i = history.length - 1; i >= 0; i--) {
            if (history[i].sleep) {
                pipelineStateCache.mergeSleepEventIndex = i;
                break;
            }
        }
        
        const oldCache = pipelineStateCache;
        const sess = pendingSessionData;
        pipelineStateCache = null;
        pendingSessionData = null;
        proceedToStep3(oldCache, sess);
    });
}
const btnSleepUpdateCancel = document.getElementById('sleep-update-cancel');
if (btnSleepUpdateCancel) {
    btnSleepUpdateCancel.addEventListener('click', () => {
        document.getElementById('sleep-update-modal').classList.remove('active');
        pipelineStateCache = null;
        pendingSessionData = null;
    });
}

// Paso 3 del Pipeline: Evaluar solapamientos y guardar
function proceedToStep3(state, sessionDataOverride = null) {
    const sessionData = sessionDataOverride || pendingSessionData;
    const history = JSON.parse(localStorage.getItem(CONFIG.storage.historyKey)) || [];
    const baseDate = new Date(sessionData.date);

    let overlapErrors = state.overlapErrors || [];
    
    // Tratamiento de sueño para guardado
    if (sessionData.sleep) {
        let sleepStartTime = sessionData.sleep.startTime;
        let sDur = 0;
        
        if (state.mergeSleepEventIndex !== -1 && history[state.mergeSleepEventIndex]) {
            sleepStartTime = history[state.mergeSleepEventIndex].sleep.startTime || null;
        }
        
        if (sleepStartTime) {
            if (sessionData.sleep.endTime && sessionData.sleep.endTime !== '--:--') {
                const [sh, sm] = sleepStartTime.split(':').map(Number);
                const [eh, em] = sessionData.sleep.endTime.split(':').map(Number);
                let startMins = sh * 60 + sm;
                let endMins = eh * 60 + em;
                if (endMins < startMins) endMins += 24 * 60;
                sDur = (endMins - startMins) * 60;
            }
            let durMins = Math.floor(sDur / 60);
            sessionData.sleep.durationStr = sDur > 0 ? `${Math.floor(durMins/60).toString().padStart(2,'0')}:${(durMins%60).toString().padStart(2,'0')}` : '--:--';
            
            let ignoreDate = null;
            if (state.mergeSleepEventIndex !== -1 && history[state.mergeSleepEventIndex]) {
                ignoreDate = history[state.mergeSleepEventIndex].date;
            }
            if (checkOverlap(history, ignoreDate, 'sleep', 'sleep', sleepStartTime, sDur, baseDate)) {
                overlapErrors.push('sleep');
                sessionData.sleep = null;
            }
        }
    }

    const hasActiveLeft = sessionData.left && sessionData.left.startTime !== null;
    const hasActiveRight = sessionData.right && sessionData.right.startTime !== null;
    const hasActiveBottle = sessionData.bottle && sessionData.bottle.startTime !== null;
    const hasActiveDiaper = sessionData.diapers !== null;
    const hasActiveSleep = sessionData.sleep !== null;

    if (!hasActiveLeft && !hasActiveRight && !hasActiveBottle && !hasActiveDiaper && !hasActiveSleep) {
        if (overlapErrors.length > 0) {
            alert(getTranslation('error_overlap'));
        } else {
            alert(getTranslation('no_active_data'));
        }
        return;
    }
    
    // Update sleep if needed
    if (sessionData.sleep && state.mergeSleepEventIndex !== -1 && history[state.mergeSleepEventIndex]) {
        history[state.mergeSleepEventIndex].sleep.endTime = sessionData.sleep.endTime;
        history[state.mergeSleepEventIndex].sleep.durationStr = sessionData.sleep.durationStr || '--:--';
        sessionData.sleep = null; 
        localStorage.setItem(CONFIG.storage.historyKey, JSON.stringify(history));
    } else if (sessionData.sleep && sessionData.sleep.startTime === null && !state.createNewSleepEvent) {
        sessionData.sleep = null;
    }

    saveAndResetSession(sessionData, state.mergeBreastEvents, overlapErrors);
}
// Registrar Session
btnRegistrar.addEventListener('click', () => {
    const now = new Date();
    const activeViewId = document.querySelector('.view.active') ? document.querySelector('.view.active').id : 'view-pecho';
    const isPechoActive = activeViewId === 'view-pecho';
    const isBiberonActive = activeViewId === 'view-biberon';

    const sleepStartText = timeSleepStart.textContent !== '--:--' ? timeSleepStart.textContent : null;
    const sleepEndText = timeSleepEnd.textContent !== '--:--' ? timeSleepEnd.textContent : null;
    let sleepObj = null;
    if (sleepStartText !== null || sleepEndText !== null) {
        sleepObj = {
            startTime: sleepStartText,
            endTime: sleepEndText,
            note: pendingNotes.sleep || ''
        };
    }

    const leftActive = isPechoActive && hourLeft.textContent !== '--:--';
    const rightActive = isPechoActive && hourRight.textContent !== '--:--';
    const bottleActive = isBiberonActive && hourBottle.textContent !== '--:--';
    const diaperActive = timeDiaper.textContent !== '--:--';
    const sleepActive = sleepObj !== null;

    const leftDateKey = leftActive ? (leftStartDate || inferDateKeyForTime(hourLeft.textContent)) : null;
    const rightDateKey = rightActive ? (rightStartDate || inferDateKeyForTime(hourRight.textContent)) : null;

    let baseDate = new Date(now);
    if (bottleActive || diaperActive || sleepActive) {
        let earliestOther = '23:59';
        if (bottleActive && hourBottle.textContent < earliestOther) earliestOther = hourBottle.textContent;
        if (earliestOther !== '23:59') {
            const [eh] = earliestOther.split(':').map(Number);
            if (eh > baseDate.getHours() + 12) {
                baseDate.setDate(baseDate.getDate() - 1);
            }
        }
    } else if (leftActive && rightActive) {
        const primaryKey = leftDateKey >= rightDateKey ? leftDateKey : rightDateKey;
        const primaryTime = (leftDateKey === rightDateKey)
            ? (hourLeft.textContent < hourRight.textContent ? hourLeft.textContent : hourRight.textContent)
            : (primaryKey === leftDateKey ? hourLeft.textContent : hourRight.textContent);
        baseDate = buildDateFromDayAndTime(primaryKey, primaryTime);
    } else if (leftActive) {
        baseDate = buildDateFromDayAndTime(leftDateKey, hourLeft.textContent);
    } else if (rightActive) {
        baseDate = buildDateFromDayAndTime(rightDateKey, hourRight.textContent);
    }

    const maxNurseSeconds = CONFIG.app.maxNurseDurationMinutes * 60;
    let sessionData = {
        date: baseDate.toISOString(),
        leftDateKey,
        rightDateKey,
        left: {
            durationSeconds: Math.min(Math.max(0, leftSeconds), maxNurseSeconds),
            startTime: leftActive ? hourLeft.textContent : null,
            note: (isPechoActive && pendingNotes.breast_left) ? pendingNotes.breast_left : ''
        },
        right: {
            durationSeconds: Math.min(Math.max(0, rightSeconds), maxNurseSeconds),
            startTime: rightActive ? hourRight.textContent : null,
            note: (isPechoActive && pendingNotes.breast_right) ? pendingNotes.breast_right : ''
        },
        bottle: {
            ml: bottleMl,
            startTime: bottleActive ? hourBottle.textContent : null,
            note: (isBiberonActive && pendingNotes.bottle) ? pendingNotes.bottle : ''
        },
        diapers: diaperActive ? { time: timeDiaper.textContent, note: pendingNotes.diaper || '' } : null,
        sleep: sleepObj
    };

    const hasActiveLeft = sessionData.left.startTime !== null;
    const hasActiveRight = sessionData.right.startTime !== null;
    const hasActiveBottle = sessionData.bottle.startTime !== null;
    const hasActiveDiaper = sessionData.diapers !== null;
    const hasActiveSleep = sessionData.sleep !== null;

    if (!hasActiveLeft && !hasActiveRight && !hasActiveBottle && !hasActiveDiaper && !hasActiveSleep) {
        alert(getTranslation('no_active_data'));
        return;
    }

    const history = JSON.parse(localStorage.getItem(CONFIG.storage.historyKey)) || [];
    const leftCompareDate = leftDateKey ? buildDateFromDayAndTime(leftDateKey, sessionData.left.startTime) : baseDate;
    const rightCompareDate = rightDateKey ? buildDateFromDayAndTime(rightDateKey, sessionData.right.startTime) : baseDate;

    // Early overlap check to filter out conflicting events
    let overlapErrors = [];
    if (sessionData.left && sessionData.left.startTime) {
        if (checkOverlap(history, null, null, 'left', sessionData.left.startTime, sessionData.left.durationSeconds, leftCompareDate)) {
            overlapErrors.push('left');
            sessionData.left.startTime = null;
        }
    }
    if (sessionData.right && sessionData.right.startTime) {
        let isOverlap = false;
        if (checkOverlap(history, null, null, 'right', sessionData.right.startTime, sessionData.right.durationSeconds, rightCompareDate)) isOverlap = true;
        if (sessionData.left && sessionData.left.startTime) {
            const s1 = new Date(rightCompareDate);
            const [h1, m1] = sessionData.right.startTime.split(':').map(Number);
            s1.setHours(h1, m1, 0, 0);
            const end1 = new Date(s1.getTime() + sessionData.right.durationSeconds * 1000);
            end1.setSeconds(0, 0);
            
            const s2 = new Date(leftCompareDate);
            const [h2, m2] = sessionData.left.startTime.split(':').map(Number);
            s2.setHours(h2, m2, 0, 0);
            const end2 = new Date(s2.getTime() + sessionData.left.durationSeconds * 1000);
            end2.setSeconds(0, 0);
            
            if (s1 < end2 && s2 < end1) {
                isOverlap = true;
            }
        }
        if (isOverlap) {
            overlapErrors.push('right');
            sessionData.right.startTime = null;
        }
    }
    if (sessionData.bottle && sessionData.bottle.startTime) {
        if (checkOverlap(history, null, null, 'bottle', sessionData.bottle.startTime, 0, baseDate)) {
            overlapErrors.push('bottle');
            sessionData.bottle.startTime = null;
        }
    }
    if (sessionData.diapers && sessionData.diapers.time) {
        if (checkOverlap(history, null, null, 'diaper', sessionData.diapers.time, 0, baseDate)) {
            overlapErrors.push('diaper');
            sessionData.diapers = null;
        }
    }
    if (sessionData.sleep && sessionData.sleep.startTime) {
        let sDur = 0;
        if (sessionData.sleep.endTime && sessionData.sleep.endTime !== '--:--') {
            const [sh, sm] = sessionData.sleep.startTime.split(':').map(Number);
            const [eh, em] = sessionData.sleep.endTime.split(':').map(Number);
            let startMins = sh * 60 + sm;
            let endMins = eh * 60 + em;
            if (endMins < startMins) endMins += 24 * 60;
            sDur = (endMins - startMins) * 60;
        }
        if (checkOverlap(history, null, null, 'sleep', sessionData.sleep.startTime, sDur, baseDate)) {
            overlapErrors.push('sleep');
            sessionData.sleep = null;
        }
    }

    const hasActiveLeftAfter = sessionData.left && sessionData.left.startTime !== null;
    const hasActiveRightAfter = sessionData.right && sessionData.right.startTime !== null;
    const hasActiveBottleAfter = sessionData.bottle && sessionData.bottle.startTime !== null;
    const hasActiveDiaperAfter = sessionData.diapers !== null;
    const hasActiveSleepAfter = sessionData.sleep !== null;

    if (!hasActiveLeftAfter && !hasActiveRightAfter && !hasActiveBottleAfter && !hasActiveDiaperAfter && !hasActiveSleepAfter) {
        if (overlapErrors.length > 0) {
            alert(getTranslation('error_overlap'));
        }
        return;
    }

    let pipelineState = {
        mergeSleepEventIndex: -1,
        createNewSleepEvent: false,
        mergeBreastEvents: false,
        overlapErrors: overlapErrors
    };

    const proceedToStep2 = () => {
        let needsMergeCheck = false;
        if (history.length > 0) {
            let lastRecord = history[history.length - 1];
            
            let lastEarliestStr = '23:59';
            if (lastRecord.left && lastRecord.left.startTime && lastRecord.left.startTime < lastEarliestStr) lastEarliestStr = lastRecord.left.startTime;
            if (lastRecord.right && lastRecord.right.startTime && lastRecord.right.startTime < lastEarliestStr) lastEarliestStr = lastRecord.right.startTime;
            if (lastRecord.bottle && lastRecord.bottle.startTime && lastRecord.bottle.startTime < lastEarliestStr) lastEarliestStr = lastRecord.bottle.startTime;
            if (lastRecord.sleep && lastRecord.sleep.startTime && lastRecord.sleep.startTime < lastEarliestStr) lastEarliestStr = lastRecord.sleep.startTime;

            const primaryDateKey = formatLocalDateKey(new Date(sessionData.date));
            let currEarliestStr = '23:59';
            if (sessionData.left.startTime && (!sessionData.leftDateKey || sessionData.leftDateKey === primaryDateKey) && sessionData.left.startTime < currEarliestStr) currEarliestStr = sessionData.left.startTime;
            if (sessionData.right.startTime && (!sessionData.rightDateKey || sessionData.rightDateKey === primaryDateKey) && sessionData.right.startTime < currEarliestStr) currEarliestStr = sessionData.right.startTime;
            if (sessionData.bottle.startTime && sessionData.bottle.startTime < currEarliestStr) currEarliestStr = sessionData.bottle.startTime;
            if (sessionData.sleep && sessionData.sleep.startTime && sessionData.sleep.startTime < currEarliestStr) currEarliestStr = sessionData.sleep.startTime;

            if (lastEarliestStr !== '23:59' && currEarliestStr !== '23:59') {
                const lastDate = new Date(lastRecord.date);
                const [lh, lm] = lastEarliestStr.split(':').map(Number);
                lastDate.setHours(lh, lm, 0, 0);

                const currDate = new Date(sessionData.date);
                const [ch, cm] = currEarliestStr.split(':').map(Number);
                currDate.setHours(ch, cm, 0, 0);

                const diffMinutes = Math.abs(currDate - lastDate) / (1000 * 60);

                if (diffMinutes <= CONFIG.app.mergeWindowMinutes && appSettings.trackDurationQuantity !== false) {
                    needsMergeCheck = true;
                }
            } else {
                const lastRecordDate = new Date(lastRecord.date);
                const now = new Date();
                const diffMinutes = (now - lastRecordDate) / (1000 * 60);

                if (diffMinutes >= 0 && diffMinutes <= CONFIG.app.mergeWindowMinutes && appSettings.trackDurationQuantity !== false) {
                    needsMergeCheck = true;
                }
            }
        }

        if (needsMergeCheck) {
            mergeContext = 'main';
            pendingSessionData = sessionData;
            pipelineStateCache = pipelineState;
            mergeModal.classList.add('active');
        } else {
            proceedToStep3(pipelineState, sessionData);
        }
    };

    if (sessionData.sleep && sessionData.sleep.startTime === null && sessionData.sleep.endTime !== null) {
        let foundEventIndex = -1;
        const maxSleepDurationHours = CONFIG.app.maxSleepDurationHours || 12;

        for (let i = history.length - 1; i >= 0; i--) {
            if (history[i].sleep) {
                let eventDate = new Date(history[i].date);
                if (history[i].sleep.startTime) {
                    const [sh, sm] = history[i].sleep.startTime.split(':').map(Number);
                    eventDate.setHours(sh, sm, 0, 0);
                }
                const diffHours = (baseDate - eventDate) / (1000 * 60 * 60);
                
                if (diffHours >= 0 && diffHours <= maxSleepDurationHours) {
                    foundEventIndex = i;
                }
                break;
            }
        }

        if (foundEventIndex !== -1) {
            const existingSleep = history[foundEventIndex].sleep;
            if (!existingSleep.endTime || existingSleep.endTime === '--:--') {
                pipelineState.mergeSleepEventIndex = foundEventIndex;
                proceedToStep2();
            } else {
                pipelineStateCache = pipelineState;
                pendingSessionData = sessionData;
                document.getElementById('sleep-update-modal').classList.add('active');
            }
        } else {
            pipelineStateCache = pipelineState;
            pendingSessionData = sessionData;
            document.getElementById('sleep-missing-modal').classList.add('active');
        }
    } else {
        proceedToStep2();
    }
});

function saveAndResetSession(sessionData, merge, overlapErrors = []) {
    const history = JSON.parse(localStorage.getItem(CONFIG.storage.historyKey)) || [];
    const primaryDateKey = formatLocalDateKey(new Date(sessionData.date));
    const separateByDay = {};

    const primaryLeft = (sessionData.left && sessionData.left.startTime)
        ? ((!sessionData.leftDateKey || sessionData.leftDateKey === primaryDateKey) ? sessionData.left : null)
        : null;
    if (sessionData.left && sessionData.left.startTime && !primaryLeft) {
        const key = sessionData.leftDateKey;
        if (!separateByDay[key]) {
            separateByDay[key] = { date: buildDateFromDayAndTime(key, sessionData.left.startTime).toISOString() };
        }
        separateByDay[key].left = sessionData.left;
    }

    const primaryRight = (sessionData.right && sessionData.right.startTime)
        ? ((!sessionData.rightDateKey || sessionData.rightDateKey === primaryDateKey) ? sessionData.right : null)
        : null;
    if (sessionData.right && sessionData.right.startTime && !primaryRight) {
        const key = sessionData.rightDateKey;
        if (!separateByDay[key]) {
            separateByDay[key] = { date: buildDateFromDayAndTime(key, sessionData.right.startTime).toISOString() };
        }
        separateByDay[key].right = sessionData.right;
    }

    const hasPrimaryEvents = !!(
        primaryLeft ||
        primaryRight ||
        (sessionData.bottle && sessionData.bottle.startTime) ||
        sessionData.diapers ||
        (sessionData.sleep && sessionData.sleep.startTime)
    );

    if (hasPrimaryEvents) {
        if (merge && history.length > 0) {
            let lastRecord = history[history.length - 1];

            if (primaryLeft && primaryLeft.durationSeconds > 0) {
                if (!lastRecord.left) lastRecord.left = {};
                lastRecord.left.durationSeconds = (lastRecord.left.durationSeconds || 0) + primaryLeft.durationSeconds;
                if (!lastRecord.left.startTime && primaryLeft.startTime) {
                    lastRecord.left.startTime = primaryLeft.startTime;
                }
            }

            if (primaryRight && primaryRight.durationSeconds > 0) {
                if (!lastRecord.right) lastRecord.right = {};
                lastRecord.right.durationSeconds = (lastRecord.right.durationSeconds || 0) + primaryRight.durationSeconds;
                if (!lastRecord.right.startTime && primaryRight.startTime) {
                    lastRecord.right.startTime = primaryRight.startTime;
                }
            }

            if (sessionData.bottle && sessionData.bottle.ml > 0) {
                lastRecord.bottle = lastRecord.bottle || { ml: 0, startTime: null };
                lastRecord.bottle.ml += sessionData.bottle.ml;
                if (!lastRecord.bottle.startTime && sessionData.bottle.startTime) {
                    lastRecord.bottle.startTime = sessionData.bottle.startTime;
                }
            }

            if (sessionData.diapers) {
                lastRecord.diapers = sessionData.diapers;
            }

            if (sessionData.sleep) {
                lastRecord.sleep = sessionData.sleep;
            }

            history[history.length - 1] = lastRecord;
        } else {
            const newSession = { date: sessionData.date };
            if (primaryLeft) newSession.left = primaryLeft;
            if (primaryRight) newSession.right = primaryRight;
            if (sessionData.bottle && sessionData.bottle.startTime) newSession.bottle = sessionData.bottle;
            if (sessionData.diapers) newSession.diapers = sessionData.diapers;
            if (sessionData.sleep && sessionData.sleep.startTime) newSession.sleep = sessionData.sleep;
            history.push(newSession);
        }
    }

    const separateSessions = Object.values(separateByDay);
    if (separateSessions.length > 0) {
        separateSessions.forEach(s => history.push(s));
        deduplicateHistoryDates(history);
        history.sort((a, b) => new Date(a.date) - new Date(b.date));
    } else if (hasPrimaryEvents) {
        deduplicateHistoryDates(history);
    }

    pendingNotes.breast_left = '';
    pendingNotes.breast_right = '';
    pendingNotes.bottle = '';
    pendingNotes.diaper = '';
    pendingNotes.sleep = '';
    if (typeof savePendingNotes === 'function') savePendingNotes();

    localStorage.setItem(CONFIG.storage.historyKey, JSON.stringify(history));

    // Highlight logic
    btnLeft.classList.remove('highlight-next');
    btnRight.classList.remove('highlight-next');
    if (CONFIG.app.highlightNextBreast) {
        if (leftSeconds > 0 && rightSeconds === 0) {
            btnRight.classList.add('highlight-next');
        } else if (rightSeconds > 0 && leftSeconds === 0) {
            btnLeft.classList.add('highlight-next');
        }
    }

    // 3. Clear the screen (Reset state and UI)
    pauseLeftTimer();
    pauseRightTimer();
    leftSeconds = 0;
    rightSeconds = 0;
    leftStartDate = null;
    rightStartDate = null;
    lastFeedingStartTime = null;

    bottleMl = 0;
    isBottlePlaying = false;
    const btnBottleEl = document.getElementById('btn-bottle');
    if (btnBottleEl) btnBottleEl.innerHTML = svgPlay;

    // Optional: Visual feedback
    timeLeft.textContent = '00:00';
    timeRight.textContent = '00:00';
    hourLeft.textContent = '--:--';
    hourRight.textContent = '--:--';

    const mlBottleEl = document.getElementById('ml-bottle');
    if (mlBottleEl) mlBottleEl.textContent = '--';
    const hourBottleEl = document.getElementById('hour-bottle');
    if (hourBottleEl) hourBottleEl.textContent = '--:--';

    timeDiaper.textContent = '--:--';
    timeSleepStart.textContent = '--:--';
    timeSleepEnd.textContent = '--:--';

    if (merge && history.length > 0) {
        let lastRecord = history[history.length - 1];
        let earliestTime = '23:59';
        if (lastRecord.left && lastRecord.left.startTime && lastRecord.left.startTime < earliestTime) earliestTime = lastRecord.left.startTime;
        if (lastRecord.right && lastRecord.right.startTime && lastRecord.right.startTime < earliestTime) earliestTime = lastRecord.right.startTime;
        if (lastRecord.bottle && lastRecord.bottle.startTime && lastRecord.bottle.startTime < earliestTime) earliestTime = lastRecord.bottle.startTime;
        if (lastRecord.sleep && lastRecord.sleep.startTime && lastRecord.sleep.startTime < earliestTime) earliestTime = lastRecord.sleep.startTime;

        if (earliestTime !== '23:59') {
            const d = new Date(lastRecord.date);
            const [h, m] = earliestTime.split(':');
            d.setHours(parseInt(h, 10), parseInt(m, 10), 0, 0);
            countdownBaseTime = d;
            updateNextFeedingTime();
        }
    }

    saveCurrentState();

    const originalText = btnRegistrar.textContent;
    btnRegistrar.textContent = getTranslation('registered');
    btnRegistrar.style.backgroundColor = 'var(--accent-primary)';

    setTimeout(() => {
        btnRegistrar.textContent = originalText;
        btnRegistrar.style.backgroundColor = '';
        if (overlapErrors && overlapErrors.length > 0) {
            alert(getTranslation('error_overlap'));
        }
    }, 200); // reduced from 2000 to show alert almost immediately but after ui update
}

// Reset next feed logic (Stop)
const btnStopNextListener = document.getElementById('btn-stop-next');
if (btnStopNextListener) {
    btnStopNextListener.addEventListener('click', () => {
        countdownBaseTime = null;
        alarmTriggered = false;
        stopAlarm();
        updateNextFeedingTime();
    });
}

// Start next feed manually logic
const btnStartNext = document.getElementById('btn-start-next');
if (btnStartNext) {
    btnStartNext.addEventListener('click', () => {
        countdownBaseTime = new Date();
        updateNextFeedingTime();
    });
}

const btnResetNext = document.getElementById('btn-reset-next');
if (btnResetNext) {
    btnResetNext.addEventListener('click', () => {
        countdownBaseTime = new Date();
        updateNextFeedingTime();
    });
}

// Stop next feed logic
const btnStopNext = document.getElementById('btn-stop-next');
if (btnStopNext) {
    btnStopNext.addEventListener('click', () => {
        countdownBaseTime = null;
        nextFeedingDate = null;
        alarmTriggered = false;
        stopAlarm();
        if (countdownInterval) {
            clearInterval(countdownInterval);
            countdownInterval = null;
        }
        nextFeedingTime.textContent = '--:--:--';
        
        updatePlayButtonState();
        saveCurrentState();
    });
}

// --- Navigation Logic ---
const navItems = document.querySelectorAll('.nav-item');
const views = document.querySelectorAll('.view');

navItems.forEach(item => {
    item.addEventListener('click', () => {
        const targetId = item.getAttribute('data-target');
        if (!targetId) return;

        // Update active class on nav items
        navItems.forEach(nav => nav.classList.remove('active'));
        item.classList.add('active');

        // Show target view

        views.forEach(view => {
            view.classList.remove('active');
            if (view.id === targetId) {
                view.classList.add('active');
            }
        });

        // Hide shared sections in history
        const sharedSections = document.getElementById('shared-sections');
        if (sharedSections) {
            if (targetId === 'view-historial' || targetId === 'view-ajustes') {
                sharedSections.style.display = 'none';
            } else {
                sharedSections.style.display = 'flex';
            }
        }

        // If history view is opened, render history
        if (targetId === 'view-historial') {
            renderHistory();
        }
    });
});

// --- History Rendering Logic ---
const historyContainer = document.getElementById('history-container');

function deduplicateHistoryDates(history) {
    let dates = new Set();
    let modified = false;
    for (let s of history) {
        while (dates.has(s.date)) {
            let d = new Date(s.date);
            d.setMilliseconds(d.getMilliseconds() + 1);
            s.date = d.toISOString();
            modified = true;
        }
        dates.add(s.date);
    }
    return modified;
}

function formatDate(dateString) {
    const d = new Date(dateString);

    // Check if it's today
    const today = new Date();
    const options = { month: 'short', day: 'numeric' };
    
    if (d.getDate() === today.getDate() && d.getMonth() === today.getMonth() && d.getFullYear() === today.getFullYear()) {
        return getTranslation('today') + ', ' + d.toLocaleDateString(currentLang, options);
    }

    return d.toLocaleDateString(currentLang, options);
}

function renderHistory() {
    const history = JSON.parse(localStorage.getItem(CONFIG.storage.historyKey)) || [];
    
    // Capture currently open day tabs before clearing
    let openDayKeys = null;
    if (historyContainer.children.length > 0) {
        openDayKeys = [];
        historyContainer.querySelectorAll('.daily-group').forEach(group => {
            const dayKeyAttr = group.getAttribute('data-day-key');
            const contentDiv = group.querySelector('div[id^="day-"]');
            if (dayKeyAttr && contentDiv && contentDiv.style.display !== 'none') {
                openDayKeys.push(dayKeyAttr);
            }
        });
    }
    
    historyContainer.innerHTML = '';

    if (history.length === 0) {
        historyContainer.innerHTML = `<div class="empty-state">\${getTranslation('empty_history')}</div>`;
        return;
    }

    // Group by day string
    const daysMap = {};
    history.forEach(session => {
        const d = new Date(session.date);
        const dayKey = d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();
        if (!daysMap[dayKey]) {
            daysMap[dayKey] = {
                date: session.date, // keep one for sorting
                sessions: [],
                totalFeedings: 0,
                totalDiapers: 0,
                totalSleeps: 0
            };
        }
        daysMap[dayKey].sessions.push(session);

        // Count totals
        let isFeeding = false;
        if (session.left && session.left.startTime) isFeeding = true;
        if (session.right && session.right.startTime) isFeeding = true;
        if (session.bottle && session.bottle.startTime) isFeeding = true;
        if (isFeeding) daysMap[dayKey].totalFeedings++;

        if (session.diapers) daysMap[dayKey].totalDiapers++;
        if (session.sleep) daysMap[dayKey].totalSleeps++;
    });

    const sortedDays = Object.values(daysMap).sort((a, b) => new Date(b.date) - new Date(a.date));

    function getSessionSortTime(session) {
        let latestTime = '';
        if (session.left && session.left.startTime && session.left.startTime > latestTime) latestTime = session.left.startTime;
        if (session.right && session.right.startTime && session.right.startTime > latestTime) latestTime = session.right.startTime;
        if (session.bottle && session.bottle.startTime && session.bottle.startTime > latestTime) latestTime = session.bottle.startTime;
        if (session.diapers) {
            let diaperTime = typeof session.diapers === 'string' ? session.diapers : (session.diapers.poop || session.diapers.pee || session.diapers.time);
            if (diaperTime && diaperTime > latestTime) latestTime = diaperTime;
        }
        if (session.sleep && session.sleep.startTime && session.sleep.startTime > latestTime) latestTime = session.sleep.startTime;
        return latestTime || '00:00';
    }

    const today = new Date();

    sortedDays.forEach((dayData, dayIndex) => {
        const d = new Date(dayData.date);
        const dayKey = d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();
        const isToday = d.getDate() === today.getDate() && d.getMonth() === today.getMonth() && d.getFullYear() === today.getFullYear();
        const shortDate = d.toLocaleDateString(currentLang, { month: 'short', day: 'numeric' });
        const dateHeaderHtml = isToday
            ? `<div class="daily-date-label" style="display: flex; flex-direction: column; line-height: 1.2;">
                            <span style="font-size: 1.1rem; font-weight: 600; white-space: nowrap;">${getTranslation('today')}</span>
                            <span style="font-size: 0.85rem; font-weight: 500; color: var(--text-secondary); white-space: nowrap;">${shortDate}</span>
                        </div>`
            : `<div class="daily-date-label" style="font-size: 1.1rem; font-weight: 600; white-space: nowrap;">${shortDate}</div>`;

        // Sort sessions inside the day by their actual event times
        dayData.sessions.sort((a, b) => getSessionSortTime(b).localeCompare(getSessionSortTime(a)));

        const isOpen = openDayKeys !== null ? openDayKeys.includes(dayKey) : dayIndex === 0;

        // Build the HTML for the day
        let dayHtml = `
            <div class="daily-group glass-card" data-day-key="${dayKey}" style="padding: 15px;">
                <div class="daily-header" style="display: flex; justify-content: space-between; align-items: center; gap: 8px; cursor: pointer;" onclick="toggleDay('day-${dayIndex}')">
                    <div style="display: flex; align-items: center; gap: 8px; min-width: 0;">
                        ${dateHeaderHtml}
                        <button class="daily-note-btn" style="position: static; padding: 4px; margin-left: 5px; background: none; border: none; color: var(--text-secondary); cursor: pointer; display: flex; align-items: center;" onclick="openDailyNoteModal('${dayKey}', event)" aria-label="Añadir nota diaria">
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2">
                                <path d="M12 20h9M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
                            </svg>
                        </button>
                    </div>
                    <div style="display: flex; align-items: center; gap: 15px; flex-shrink: 0;">
                        <div style="display: flex; align-items: center; gap: 5px; color: var(--text-secondary); font-weight: 600;">
                            <span style="font-size: 1.2rem;">🍼</span> ${dayData.totalFeedings}
                        </div>
                        <div style="display: flex; align-items: center; gap: 5px; color: var(--text-secondary); font-weight: 600;">
                            <span style="font-size: 1.2rem;">💩</span> ${dayData.totalDiapers}
                        </div>
                        <div style="display: flex; align-items: center; gap: 5px; color: var(--text-secondary); font-weight: 600;">
                            <span style="font-size: 1.2rem;">💤</span> ${dayData.totalSleeps}
                        </div>
                        <svg id="icon-day-${dayIndex}" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" style="transition: transform 0.3s; ${isOpen ? 'transform: rotate(180deg);' : ''}">
                            <polyline points="6 9 12 15 18 9"></polyline>
                        </svg>
                    </div>
                </div>
                <div id="day-${dayIndex}" style="display: ${isOpen ? 'flex' : 'none'}; flex-direction: column; gap: 10px; margin-top: 15px; border-top: 1px solid var(--card-border); padding-top: 15px;">
        `;

        dayData.sessions.forEach(session => {
            const sid = session.date;
            const sessionEvents = [];

            // Left feeding
            if (session.left && session.left.startTime) {
                sessionEvents.push({
                    id: sid, key: 'left', timeStr: session.left.startTime, type: `${getTranslation('tab_pecho')} ${getTranslation('breast_left')}`, desc: Math.round(session.left.durationSeconds / 60) > 0 ? `${Math.round(session.left.durationSeconds / 60)}min` : '', icon: '🍼', note: session.left.note || ''
                });
            }
            // Right feeding
            if (session.right && session.right.startTime) {
                sessionEvents.push({
                    id: sid, key: 'right', timeStr: session.right.startTime, type: `${getTranslation('tab_pecho')} ${getTranslation('breast_right')}`, desc: Math.round(session.right.durationSeconds / 60) > 0 ? `${Math.round(session.right.durationSeconds / 60)}min` : '', icon: '🍼', note: session.right.note || ''
                });
            }
            // Bottle feeding
            if (session.bottle && session.bottle.startTime) {
                sessionEvents.push({
                    id: sid, key: 'bottle', timeStr: session.bottle.startTime, type: getTranslation('tab_biberon'), desc: session.bottle.ml > 0 ? `${session.bottle.ml} mL` : '', icon: '🍼', note: session.bottle.note || ''
                });
            }
            // Diaper
            if (session.diapers) {
                let diaperTime = typeof session.diapers === 'string' ? session.diapers : (session.diapers.poop || session.diapers.pee || session.diapers.time);
                let diaperNote = typeof session.diapers === 'object' ? (session.diapers.note || '') : '';
                if (diaperTime) {
                    sessionEvents.push({ id: sid, key: 'diaper', timeStr: diaperTime, type: getTranslation('diaper_change'), desc: '', icon: '💩', note: diaperNote });
                }
            }
            // Sleep
            if (session.sleep && session.sleep.startTime) {
                sessionEvents.push({
                    id: sid, key: 'sleep', timeStr: session.sleep.startTime, type: getTranslation('sleep'), desc: (session.sleep.durationStr && session.sleep.durationStr !== '--:--') ? session.sleep.durationStr : '', icon: '💤', note: session.sleep.note || ''
                });
            }

            if (sessionEvents.length === 0) return;
            sessionEvents.sort((a, b) => b.timeStr.localeCompare(a.timeStr));

            let containerPadding = appSettings.compactHistory ? 'padding: 6px 12px;' : '';
            let sessionHtml = `<div class="history-item" style="flex-direction: column; align-items: stretch; gap: 0; ${containerPadding}">`;

            sessionEvents.forEach((ev, idx) => {
                const borderTop = idx > 0 ? (appSettings.compactHistory ? `border-top: 1px solid var(--card-border); margin-top: 6px; padding-top: 6px;` : `border-top: 1px solid var(--card-border); margin-top: 8px; padding-top: 8px;`) : '';

                if (appSettings.compactHistory) {
                    const noteHtml = ev.note ? `<div class="history-note-content" contenteditable="true" onblur="saveInlineNote('${ev.id}', '${ev.key}', this.innerText)" onclick="event.stopPropagation();" style="display: none; width: 100%; margin-top: 8px; padding: 8px 10px; background: rgba(0,0,0,0.05); border-radius: 8px; font-size: 0.9rem; color: var(--text-secondary); white-space: pre-wrap; line-height: 1.3; outline: none; cursor: text;">${ev.note}</div>` : '';
                    const infoBadge = ev.note ? `<div class="info-badge" style="position: absolute; top: -6px; left: -6px; background: rgba(96, 165, 250, 0.85); color: white; width: 14px; height: 14px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 9px; font-weight: bold; box-shadow: 0 1px 3px rgba(0,0,0,0.2); z-index: 10;">i</div>` : '';
                    const toggleClass = ev.note ? 'has-note' : '';
                    const clickHandler = ev.note ? `onclick="const nc = this.querySelector('.history-note-content'); nc.style.display = nc.style.display === 'none' ? 'block' : 'none';"` : '';
                    const cursorStyle = ev.note ? `cursor: pointer;` : '';

                    sessionHtml += `
                        <div class="history-event-row ${toggleClass}" ${clickHandler} style="display: flex; flex-direction: column; width: 100%; ${borderTop} ${cursorStyle}; padding-top: 2px; padding-bottom: 2px;">
                            <div style="display: flex; align-items: center; gap: 12px; width: 100%;">
                                <!-- Left Column: Time & Duration -->
                                <div style="position: relative; display: flex; flex-direction: column; align-items: center; min-width: 55px; margin-top: 4px;">
                                    ${infoBadge}
                                    <div class="history-time" style="font-size: 1.1rem; font-weight: 600; line-height: 1.1;">${ev.timeStr}</div>
                                    ${ev.desc ? `<div class="history-desc" style="font-size: 0.85rem; color: var(--text-secondary); font-weight: 500; margin-top: 2px; line-height: 1.1;">${ev.desc}</div>` : ''}
                                </div>
                                
                                <!-- Right Column: Type & Actions -->
                                <div style="display: flex; align-items: center; justify-content: space-between; flex: 1;">
                                    <div class="history-title" style="font-size: 0.95rem; font-weight: 500; line-height: 1.2;">${ev.type}</div>
                                    <div class="history-actions" style="display: flex; gap: 4px; flex-shrink: 0; align-items: center;">
                                        <span style="font-size: 1.1rem; margin-right: 4px;">${ev.icon}</span>
                                        <button class="action-btn edit-btn" onclick="editEvent('${ev.id}', '${ev.key}'); event.stopPropagation();" title="Editar">
                                            <svg viewBox="0 0 24 24" fill="none" stroke="#3b82f6" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>
                                        </button>
                                        <button class="action-btn delete-btn" onclick="deleteEvent('${ev.id}', '${ev.key}'); event.stopPropagation();" title="Borrar">
                                            <svg viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                                        </button>
                                    </div>
                                </div>
                            </div>
                            ${noteHtml}
                        </div>
                    `;
                } else {
                    const noteValue = ev.note || '';

                    sessionHtml += `
                        <div class="history-event-row" style="display: flex; width: 100%; gap: 12px; align-items: center; ${borderTop}">
                            <!-- Left Column: Time & Duration -->
                            <div style="display: flex; flex-direction: column; align-items: center; min-width: 65px;">
                                <div class="history-time" style="font-size: 1.1rem; font-weight: 600;">${ev.timeStr}</div>
                                ${ev.desc ? `<div class="history-desc" style="font-size: 0.85rem; color: var(--text-secondary); font-weight: 500; margin-top: 2px;">${ev.desc}</div>` : ''}
                            </div>
                            
                            <!-- Right Column: Type, Actions & Notes -->
                            <div style="display: flex; flex-direction: column; flex: 1;">
                                <div style="display: flex; align-items: center; justify-content: space-between; width: 100%;">
                                    <div class="history-title" style="font-size: 0.95rem; font-weight: 500; line-height: 1.2;">${ev.type}</div>
                                    <div class="history-actions" style="display: flex; gap: 4px; flex-shrink: 0; align-items: center;">
                                        <span style="font-size: 1.1rem; margin-right: 4px;">${ev.icon}</span>
                                        <button class="action-btn edit-btn" onclick="editEvent('${ev.id}', '${ev.key}')" title="Editar">
                                            <svg viewBox="0 0 24 24" fill="none" stroke="#3b82f6" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>
                                        </button>
                                        <button class="action-btn delete-btn" onclick="deleteEvent('${ev.id}', '${ev.key}')" title="Borrar">
                                            <svg viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                                        </button>
                                    </div>
                                </div>
                                <div style="margin-top: 6px; font-size: 0.9rem; color: var(--text-secondary); width: 100%;">
                                    <strong>Notas:</strong>
                                    <span contenteditable="true" 
                                          onblur="saveInlineNote('${ev.id}', '${ev.key}', this.innerText)" 
                                          style="outline: none; border-bottom: 1px dashed rgba(0,0,0,0.15); cursor: text; white-space: pre-wrap; break-word: break-word;">${noteValue}</span>
                                </div>
                            </div>
                        </div>
                    `;
                }
            });

            sessionHtml += `</div>`;
            dayHtml += sessionHtml;
        });

        
        const dailyNotes = JSON.parse(localStorage.getItem('babyLogDailyNotes')) || {};
        const dailyNoteText = dailyNotes[dayKey] || '';
        let dailyNoteHTML = '';
        if (dailyNoteText) {
            dailyNoteHTML = `
                <div class="history-item glass-card" style="margin-top: 10px; padding: 10px; background: rgba(255,255,255,0.4); border-left: 3px solid var(--accent-primary);">
                    <div style="font-size: 0.95rem; font-style: italic; color: var(--text-primary); white-space: pre-wrap;">${dailyNoteText}</div>
                </div>
            `;
        }
        dayHtml += dailyNoteHTML + `
                </div>
            </div>
        `;

        historyContainer.insertAdjacentHTML('beforeend', dayHtml);
    });
}

window.toggleDay = function (dayId) {
    const el = document.getElementById(dayId);
    const icon = document.getElementById('icon-' + dayId);
    if (el.style.display === 'none') {
        el.style.display = 'flex';
        icon.style.transform = 'rotate(180deg)';
    } else {
        el.style.display = 'none';
        icon.style.transform = 'rotate(0deg)';
    }
};



// Logic for Editing and Deleting History Events

function recalculateNextFeedingFromHistory(history) {
    const hourLeftEl = document.getElementById('hour-left');
    const hourRightEl = document.getElementById('hour-right');
    const hourBottleEl = document.getElementById('hour-bottle');
    if (hourLeftEl && hourLeftEl.textContent === '--:--' &&
        hourRightEl && hourRightEl.textContent === '--:--' &&
        hourBottleEl && hourBottleEl.textContent === '--:--') {

        let foundLastFeedingTime = null;
        for (let i = 0; i < history.length; i++) {
            const s = history[i];
            const times = [];
            if (s.left && s.left.startTime) times.push(s.left.startTime);
            if (s.right && s.right.startTime) times.push(s.right.startTime);
            if (s.bottle && s.bottle.startTime) times.push(s.bottle.startTime);
            if (s.sleep && s.sleep.startTime) times.push(s.sleep.startTime);
            
            times.forEach(timeStr => {
                const d = new Date(s.date);
                const [h, m] = timeStr.split(':');
                d.setHours(parseInt(h, 10), parseInt(m, 10), 0, 0);
                if (!foundLastFeedingTime || d > foundLastFeedingTime) {
                    foundLastFeedingTime = d;
                }
            });
        }
        if (foundLastFeedingTime) {
            if (appSettings.autoNextFeeding !== false) countdownBaseTime = foundLastFeedingTime;
            lastFeedingStartTime = foundLastFeedingTime;
        } else {
            if (appSettings.autoNextFeeding !== false) countdownBaseTime = null;
            lastFeedingStartTime = null;
        }
        updateNextFeedingTime();
    }
}

let currentDeleteId = null;
let currentDeleteKey = null;

let currentEditId = null;
let currentEditKey = null;

// Delete Modal Logic
const deleteModal = document.getElementById('delete-modal');
const btnDeleteConfirm = document.getElementById('delete-confirm');
const btnDeleteCancel = document.getElementById('delete-cancel');

window.deleteEvent = function (id, key) {
    currentDeleteId = id;
    currentDeleteKey = key;
    deleteModal.classList.add('active');
};

function closeDeleteModal() {
    deleteModal.classList.remove('active');
    currentDeleteId = null;
    currentDeleteKey = null;
}
btnDeleteCancel.addEventListener('click', closeDeleteModal);
deleteModal.addEventListener('click', (e) => {
    if (e.target === deleteModal) closeDeleteModal();
});

btnDeleteConfirm.addEventListener('click', () => {
    if (!currentDeleteId || !currentDeleteKey) return;

    let history = JSON.parse(localStorage.getItem(CONFIG.storage.historyKey)) || [];
    const index = history.findIndex(s => s.date === currentDeleteId);
    if (index !== -1) {
        let record = history[index];
        if (currentDeleteKey === 'bottle') {
            record.bottle = null;
        } else if (currentDeleteKey === 'diaper') {
            record.diapers = null;
        } else if (currentDeleteKey === 'sleep') {
            record.sleep = null;
        } else if (currentDeleteKey === 'left' || currentDeleteKey === 'right') {
            record[currentDeleteKey] = null;
        }

        // If session is completely empty, remove it entirely
        if (!record.left?.startTime && !record.right?.startTime && !record.bottle?.startTime && !record.diapers && !record.sleep) {
            history.splice(index, 1);
        }

        localStorage.setItem(CONFIG.storage.historyKey, JSON.stringify(history));

        // Recalculate next feeding time from previous history record if no active feeding is ongoing
        recalculateNextFeedingFromHistory(history);

        renderHistory();
    }
    closeDeleteModal();
});

// Edit Modal Logic
const editModal = document.getElementById('edit-modal');
const editDate = document.getElementById('edit-date');
const editHour = document.getElementById('edit-hour');
const editMinute = document.getElementById('edit-minute');
const editDurationContainer = document.getElementById('edit-duration-container');
const editDuration = document.getElementById('edit-duration');
const btnEditSave = document.getElementById('edit-save');
const btnEditCancel = document.getElementById('edit-cancel');

let isAddingNew = false;

editHour.addEventListener('focus', function () { this.select(); });
editMinute.addEventListener('focus', function () { this.select(); });
editDuration.addEventListener('focus', function () { this.select(); });
editDuration.addEventListener('input', function () {
    const type = eventType ? eventType.value : null;
    const max = (type === 'bottle') ? CONFIG.app.maxBottleQuantityMl : (type === 'sleep' ? 1440 : CONFIG.app.maxNurseDurationMinutes);
    if (this.value !== '' && parseInt(this.value) > max) {
        this.value = max;
    }
});

const btnAddEvent = document.getElementById('btn-add-event');
const eventType = document.getElementById('event-type');

function openEventModal(isNew, editId = null, editKey = null) {
    let history = JSON.parse(localStorage.getItem(CONFIG.storage.historyKey)) || [];
    let session = null;
    
    if (!isNew && editId) {
        const index = history.findIndex(s => s.date === editId);
        if (index === -1) return;
        session = history[index];
    }

    isAddingNew = isNew;
    currentEditId = isNew ? null : editId;
    currentEditKey = isNew ? null : editKey;
    
    document.getElementById('modal-title').textContent = isNew ? getTranslation('add_record') : getTranslation('edit_record');
    if (eventType) {
        eventType.style.display = 'block';
        if (isNew) {
            eventType.value = 'left';
        } else if (editKey) {
            eventType.value = editKey;
        }
    }

    const editNote = document.getElementById('edit-note');
    if (editNote) editNote.value = '';

    let targetDate = new Date();
    let targetTimeStr = '';

    if (!isNew && session) {
        targetDate = new Date(session.date);
        
        if (editKey === 'left' || editKey === 'right') {
            const data = session[editKey];
            targetTimeStr = data.startTime;
            editDuration.value = Math.round(data.durationSeconds / 60);
            editDurationContainer.style.display = 'flex';
            document.querySelector('#edit-duration-container .sub-label').textContent = getTranslation('duration_mins');
            editDuration.placeholder = getTranslation('min_placeholder') || 'Min';
            if (editNote) editNote.value = data.note || '';
        } else if (editKey === 'bottle') {
            targetTimeStr = session.bottle.startTime;
            editDuration.value = session.bottle.ml;
            editDurationContainer.style.display = 'flex';
            document.querySelector('#edit-duration-container .sub-label').textContent = getTranslation('amount') + ' (mL)';
            editDuration.placeholder = 'mL';
            if (editNote) editNote.value = session.bottle.note || '';
        } else if (editKey === 'diaper') {
            let diaperTime = null;
            if (typeof session.diapers === 'string') {
                diaperTime = session.diapers;
            } else if (typeof session.diapers === 'object') {
                diaperTime = session.diapers.poop || session.diapers.pee || session.diapers.time;
                if (editNote) editNote.value = session.diapers.note || '';
            }
            targetTimeStr = diaperTime;
            document.getElementById('edit-duration-container').style.display = 'none';
        } else if (editKey === 'sleep') {
            targetTimeStr = session.sleep.startTime;
            const dur = session.sleep.durationStr || '--:--';
            if (dur !== '--:--') {
                const [h, m] = dur.split(':').map(Number);
                editDuration.value = (h * 60) + m;
            }
            editDurationContainer.style.display = 'flex';
            document.querySelector('#edit-duration-container .sub-label').textContent = getTranslation('duration_mins');
            editDuration.placeholder = getTranslation('min_placeholder') || 'Min';
            if (editNote) editNote.value = session.sleep.note || '';
        }
    } else {
        const now = new Date();
        targetTimeStr = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;
        editDuration.value = '';
    }

    if (editDate) {
        editDate.innerHTML = '';
        const todayOnly = new Date();
        todayOnly.setHours(0, 0, 0, 0);

        const targetDateOnly = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate());
        const isToday = targetDateOnly.getTime() === todayOnly.getTime();

        const prevDate = new Date(targetDateOnly);
        prevDate.setDate(prevDate.getDate() - 1);

        const nextDate = new Date(targetDateOnly);
        nextDate.setDate(nextDate.getDate() + 1);

        if (!isToday && !isNew) {
            const nextOpt = document.createElement('option');
            nextOpt.value = nextDate.toISOString();
            nextOpt.textContent = formatDate(nextDate.toISOString());
            editDate.appendChild(nextOpt);
        }

        const currOpt = document.createElement('option');
        currOpt.value = targetDateOnly.toISOString();
        currOpt.textContent = formatDate(targetDateOnly.toISOString());
        currOpt.selected = true;
        editDate.appendChild(currOpt);

        const prevOpt = document.createElement('option');
        prevOpt.value = prevDate.toISOString();
        prevOpt.textContent = formatDate(prevDate.toISOString());
        editDate.appendChild(prevOpt);
    }

    if (targetTimeStr && targetTimeStr.includes(':')) {
        const [h, m] = targetTimeStr.split(':');
        editHour.value = h;
        editMinute.value = m;
    }

    if (isNew && eventType) {
        eventType.dispatchEvent(new Event('change'));
    }
    
    // Dispatch custom events to update UI if needed
    editHour.dispatchEvent(new Event('change', { bubbles: true }));
    editMinute.dispatchEvent(new Event('change', { bubbles: true }));

    editModal.classList.add('active');
}

if (btnAddEvent) {
    btnAddEvent.addEventListener('click', () => openEventModal(true));
}

if (eventType) {
    eventType.addEventListener('change', () => {
        const val = eventType.value;
        if (val === 'left' || val === 'right') {
            editDurationContainer.style.display = 'flex';
            document.querySelector('#edit-duration-container .sub-label').textContent = getTranslation('duration_mins');
            editDuration.placeholder = getTranslation('min_placeholder') || 'Min';
            if (editDuration.value !== '' && parseInt(editDuration.value) > CONFIG.app.maxNurseDurationMinutes) {
                editDuration.value = CONFIG.app.maxNurseDurationMinutes;
            }
        } else if (val === 'bottle') {
            editDurationContainer.style.display = 'flex';
            document.querySelector('#edit-duration-container .sub-label').textContent = getTranslation('amount') + ' (mL)';
            editDuration.placeholder = 'mL';
        } else if (val === 'diaper') {
            document.getElementById('edit-duration-container').style.display = 'none';
        } else if (val === 'sleep') {
            document.getElementById('edit-duration-container').style.display = 'flex';
            document.querySelector('#edit-duration-container .sub-label').textContent = getTranslation('duration_mins');
            editDuration.placeholder = getTranslation('min_placeholder') || 'Min';
        }
    });
}

window.saveInlineNote = function (id, key, newNoteText) {
    let history = JSON.parse(localStorage.getItem(CONFIG.storage.historyKey)) || [];
    const index = history.findIndex(s => s.date === id);
    if (index === -1) return;

    let session = history[index];
    let noteVal = newNoteText.trim();

    if (key === 'left') {
        session.left.note = noteVal;
    } else if (key === 'right') {
        session.right.note = noteVal;
    } else if (key === 'bottle') {
        session.bottle.note = noteVal;
    } else if (key === 'diaper') {
        let oldObj = typeof session.diapers === 'object' ? session.diapers : { time: session.diapers };
        session.diapers = { ...oldObj, note: noteVal };
    } else if (key === 'sleep') {
        session.sleep.note = noteVal;
    }

    history[index] = session;
    localStorage.setItem(CONFIG.storage.historyKey, JSON.stringify(history));
    // No need to re-render, the UI is already showing the new text!
};

window.editEvent = function (id, key) {
    openEventModal(false, id, key);
};

function closeEditModal() {
    editModal.classList.remove('active');
    currentEditId = null;
    currentEditKey = null;
}
btnEditCancel.addEventListener('click', closeEditModal);
editModal.addEventListener('click', (e) => {
    if (e.target === editModal) closeEditModal();
});

btnEditSave.addEventListener('click', () => {
    let history = JSON.parse(localStorage.getItem(CONFIG.storage.historyKey)) || [];
    let h = parseInt(editHour.value) || 0;
    let m = parseInt(editMinute.value) || 0;
    h = Math.max(0, Math.min(23, h));
    m = Math.max(0, Math.min(59, m));
    const newTime = `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
    const editNote = document.getElementById('edit-note');
    const noteVal = editNote ? editNote.value.trim() : '';

    const selectedDate = editDate && editDate.value ? new Date(editDate.value) : new Date();
    
    // Helper to find merge target
    const findMergeTarget = (evDateStr, excludeSessionId) => {
        if (!evDateStr) return null;
        const evDate = new Date(selectedDate);
        const [eh, em] = evDateStr.split(':').map(Number);
        evDate.setHours(eh, em, 0, 0);

        let targetId = null;
        let minDiff = Infinity;
        for (const session of history) {
            if (excludeSessionId && session.date === excludeSessionId) continue;
            
            // Collect all possible start times for this session
            const times = [];
            if (session.left?.startTime) times.push(session.left.startTime);
            if (session.right?.startTime) times.push(session.right.startTime);
            if (session.bottle?.startTime) times.push(session.bottle.startTime);
            if (session.sleep?.startTime) times.push(session.sleep.startTime);
            if (session.diapers) {
                if (typeof session.diapers === 'string') times.push(session.diapers);
                else if (session.diapers.time) times.push(session.diapers.time);
            }
            
            if (times.length > 0) {
                const sDate = new Date(session.date);
                for (const sTimeStr of times) {
                    const [sh, sm] = sTimeStr.split(':').map(Number);
                    sDate.setHours(sh, sm, 0, 0);
                    
                    let diffMins = Math.abs((evDate - sDate) / (1000 * 60));
                    
                    if (diffMins <= CONFIG.app.mergeWindowMinutes && diffMins < minDiff) {
                        minDiff = diffMins;
                        targetId = session.date;
                    }
                }
            }
        }
        return targetId;
    };

    if (isAddingNew) {
        const type = eventType ? eventType.value : 'left';
        const now = new Date();
        now.setFullYear(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate());
        let newSession = { date: now.toISOString() };

        let dur = parseInt(editDuration.value) || 0;
        if (type === 'left' || type === 'right') {
            dur = Math.min(Math.max(0, dur), CONFIG.app.maxNurseDurationMinutes);
        }
        if (type === 'left') newSession.left = { startTime: newTime, durationSeconds: dur * 60, note: noteVal };
        else if (type === 'right') newSession.right = { startTime: newTime, durationSeconds: dur * 60, note: noteVal };
        else if (type === 'bottle') newSession.bottle = { startTime: newTime, ml: dur, note: noteVal };
        else if (type === 'diaper') newSession.diapers = { time: newTime, note: noteVal };
        else if (type === 'sleep') {
            const durH = Math.floor(dur / 60).toString().padStart(2, '0');
            const durM = (dur % 60).toString().padStart(2, '0');
            newSession.sleep = { startTime: newTime, durationStr: `${durH}:${durM}`, note: noteVal };
        }

        // Overlap Check
        if (checkOverlap(history, null, null, type, newTime, (type === 'left' || type === 'right') ? dur * 60 : (type === 'sleep' ? dur * 60 : 0), now)) {
            alert(getTranslation('error_overlap'));
            return;
        }

        const mergeTargetId = appSettings.trackDurationQuantity !== false ? findMergeTarget(newTime, null) : null;
        if (mergeTargetId) {
            mergeContext = 'manual';
            pendingSessionData = {
                ...newSession,
                targetSessionId: mergeTargetId,
                fullSession: newSession
            };
            closeEditModal();
            mergeModal.classList.add('active');
            return;
        }

        history.push(newSession);
        localStorage.setItem(CONFIG.storage.historyKey, JSON.stringify(history));
        recalculateNextFeedingFromHistory(history);
        renderHistory();
        closeEditModal();
        return;
    }

    if (!currentEditId || !currentEditKey) return;
    const index = history.findIndex(s => s.date === currentEditId);
    if (index === -1) {
        closeEditModal();
        return;
    }

    let session = history[index];
    // Deep clone the session to manipulate it safely
    session = JSON.parse(JSON.stringify(session));

    const d = new Date(session.date);
    d.setFullYear(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate());
    session.date = d.toISOString();

    const targetKey = eventType ? eventType.value : currentEditKey;
    
    // Overlap Check
    let dur = parseInt(editDuration.value) || 0;
    if (targetKey === 'left' || targetKey === 'right') {
        dur = Math.min(Math.max(0, dur), CONFIG.app.maxNurseDurationMinutes);
    }
    if (checkOverlap(history, currentEditId, currentEditKey, targetKey, newTime, (targetKey === 'left' || targetKey === 'right' || targetKey === 'sleep') ? dur * 60 : 0, d)) {
        alert(getTranslation('error_overlap'));
        return;
    }

    // Build the isolated event data for potential merging
    let eventDataObj = {};
    if (targetKey === 'left' || targetKey === 'right') {
        eventDataObj[targetKey] = { startTime: newTime, durationSeconds: Math.max(0, dur) * 60, note: noteVal };
    } else if (targetKey === 'bottle') {
        eventDataObj.bottle = { startTime: newTime, ml: Math.max(0, dur), note: noteVal };
    } else if (targetKey === 'diaper') {
        eventDataObj.diapers = { time: newTime, note: noteVal };
    } else if (targetKey === 'sleep') {
        const durH = Math.floor(dur / 60).toString().padStart(2, '0');
        const durM = (dur % 60).toString().padStart(2, '0');
        eventDataObj.sleep = { startTime: newTime, durationStr: `${durH}:${durM}`, note: noteVal };
    }

    // Update the session in memory
    const oldProp = currentEditKey === 'diaper' ? 'diapers' : currentEditKey;
    const newProp = targetKey === 'diaper' ? 'diapers' : targetKey;
    
    // Check if the current session has other events
    const remainingSession = JSON.parse(JSON.stringify(session));
    delete remainingSession[oldProp];
    const hasOtherEvents = !!(remainingSession.left || remainingSession.right || remainingSession.bottle || remainingSession.diapers || remainingSession.sleep);
    
    // Temporarily update history to test merging
    if (hasOtherEvents) {
        history[index] = remainingSession;
    } else {
        history.splice(index, 1);
    }
    
    // Check if the edited event falls into any session's merge window
    const mergeTargetId = appSettings.trackDurationQuantity !== false ? findMergeTarget(newTime, null) : null;
    
    if (mergeTargetId) {
        if (mergeTargetId === currentEditId && hasOtherEvents) {
            // It still belongs to the same session!
            history = JSON.parse(localStorage.getItem(CONFIG.storage.historyKey)) || [];
            
            if (targetKey !== currentEditKey) delete session[oldProp];
            if (targetKey === 'left') session.left = { ...session.left, ...eventDataObj.left };
            else if (targetKey === 'right') session.right = { ...session.right, ...eventDataObj.right };
            else if (targetKey === 'bottle') session.bottle = { ...session.bottle, ...eventDataObj.bottle };
            else if (targetKey === 'diaper') {
                let oldObj = typeof session.diapers === 'object' ? session.diapers : {};
                if (targetKey !== currentEditKey) oldObj = {};
                session.diapers = { ...oldObj, ...eventDataObj.diapers };
            }
            else if (targetKey === 'sleep') session.sleep = { ...session.sleep, ...eventDataObj.sleep };
            
            history[index] = session;
            localStorage.setItem(CONFIG.storage.historyKey, JSON.stringify(history));
            recalculateNextFeedingFromHistory(history);
            renderHistory();
            closeEditModal();
            return;
        } else {
            // Overlaps with a DIFFERENT session
            history = JSON.parse(localStorage.getItem(CONFIG.storage.historyKey)) || [];
            
            if (targetKey !== currentEditKey) delete session[oldProp];
            if (targetKey === 'left') session.left = { ...session.left, ...eventDataObj.left };
            else if (targetKey === 'right') session.right = { ...session.right, ...eventDataObj.right };
            else if (targetKey === 'bottle') session.bottle = { ...session.bottle, ...eventDataObj.bottle };
            else if (targetKey === 'diaper') {
                let oldObj = typeof session.diapers === 'object' ? session.diapers : {};
                if (targetKey !== currentEditKey) oldObj = {};
                session.diapers = { ...oldObj, ...eventDataObj.diapers };
            }
            else if (targetKey === 'sleep') session.sleep = { ...session.sleep, ...eventDataObj.sleep };
            
            mergeContext = 'edit';
            pendingSessionData = {
                ...eventDataObj,
                isEdit: true,
                id: currentEditId,
                editKey: currentEditKey,
                targetSessionId: mergeTargetId,
                fullSession: session
            };
            closeEditModal();
            mergeModal.classList.add('active');
            return;
        }
    } else {
        // Does not overlap with anything, create or update standalone session
        history = JSON.parse(localStorage.getItem(CONFIG.storage.historyKey)) || [];
        
        if (hasOtherEvents) {
            delete history[index][oldProp];
            const newSession = {
                date: d.toISOString(),
                ...eventDataObj
            };
            history.push(newSession);
        } else {
            if (targetKey !== currentEditKey) delete history[index][oldProp];
            if (targetKey === 'left') history[index].left = { ...history[index].left, ...eventDataObj.left };
            else if (targetKey === 'right') history[index].right = { ...history[index].right, ...eventDataObj.right };
            else if (targetKey === 'bottle') history[index].bottle = { ...history[index].bottle, ...eventDataObj.bottle };
            else if (targetKey === 'diaper') {
                let oldObj = typeof history[index].diapers === 'object' ? history[index].diapers : {};
                if (targetKey !== currentEditKey) oldObj = {};
                history[index].diapers = { ...oldObj, ...eventDataObj.diapers };
            }
            else if (targetKey === 'sleep') history[index].sleep = { ...history[index].sleep, ...eventDataObj.sleep };
            
            const newDate = new Date(selectedDate);
            const [nh, nm] = newTime.split(':').map(Number);
            newDate.setHours(nh, nm, 0, 0);
            history[index].date = newDate.toISOString();
        }
        
        history.sort((a, b) => new Date(b.date) - new Date(a.date));
        localStorage.setItem(CONFIG.storage.historyKey, JSON.stringify(history));
        recalculateNextFeedingFromHistory(history);
        renderHistory();
        closeEditModal();
        return;
    }
});


// --- Time Modal Logic ---
const timeModal = document.getElementById('time-modal');
const modalHour = document.getElementById('modal-hour');
const modalMinute = document.getElementById('modal-minute');
const modalSave = document.getElementById('modal-save');
const modalCancel = document.getElementById('modal-cancel');

modalHour.addEventListener('focus', function () { this.select(); });
modalMinute.addEventListener('focus', function () { this.select(); });
let currentTargetId = null;

// Open modal
document.querySelectorAll('.time-clickable').forEach(el => {
    el.addEventListener('click', () => {
        const targetId = el.getAttribute('data-target');

        if (targetId === 'ml-bottle') {
            openMlModal();
            return;
        }

        currentTargetId = targetId;
        const currentVal = document.getElementById(currentTargetId).textContent;

        if (currentVal !== '--:--') {
            const [h, m] = currentVal.split(':');
            modalHour.value = h;
            modalMinute.value = m;
        } else {
            const now = new Date();
            modalHour.value = now.getHours().toString().padStart(2, '0');
            modalMinute.value = now.getMinutes().toString().padStart(2, '0');
        }

        timeModal.classList.add('active');
    });
});

// Close modal
function closeModal() {
    timeModal.classList.remove('active');
    currentTargetId = null;
}
modalCancel.addEventListener('click', closeModal);
timeModal.addEventListener('click', (e) => {
    if (e.target === timeModal) closeModal();
});

// Save modal
modalSave.addEventListener('click', () => {
    if (currentTargetId) {
        let h = parseInt(modalHour.value) || 0;
        let m = parseInt(modalMinute.value) || 0;

        // Boundaries
        h = Math.max(0, Math.min(23, h));
        m = Math.max(0, Math.min(59, m));

        const formattedH = h.toString().padStart(2, '0');
        const formattedM = m.toString().padStart(2, '0');

        const targetEl = document.getElementById(currentTargetId);

        if (currentTargetId === 'hour-left' || currentTargetId === 'hour-right' || currentTargetId === 'hour-bottle') {
            const oldTimeStr = targetEl.textContent;
            const newTimeStr = `${formattedH}:${formattedM}`;
            if (oldTimeStr !== '--:--') {
                const [oldH, oldM] = oldTimeStr.split(':').map(Number);
                let diffMins = (h * 60 + m) - (oldH * 60 + oldM);

                if (diffMins > 12 * 60) diffMins -= 24 * 60;
                else if (diffMins < -12 * 60) diffMins += 24 * 60;

                const newLogicalMins = (oldH * 60 + oldM) + diffMins;
                if (currentTargetId === 'hour-left') {
                    const baseKey = leftStartDate || inferDateKeyForTime(oldTimeStr);
                    if (newLogicalMins < 0) leftStartDate = shiftDateKey(baseKey, -1);
                    else if (newLogicalMins >= 24 * 60) leftStartDate = shiftDateKey(baseKey, 1);
                    else leftStartDate = baseKey;
                } else if (currentTargetId === 'hour-right') {
                    const baseKey = rightStartDate || inferDateKeyForTime(oldTimeStr);
                    if (newLogicalMins < 0) rightStartDate = shiftDateKey(baseKey, -1);
                    else if (newLogicalMins >= 24 * 60) rightStartDate = shiftDateKey(baseKey, 1);
                    else rightStartDate = baseKey;
                }

                const diffSeconds = diffMins * 60;
                const maxNurseSeconds = CONFIG.app.maxNurseDurationMinutes * 60;

                if (currentTargetId === 'hour-left' && (leftSeconds !== 0 || leftTimerInterval)) {
                    leftSeconds -= diffSeconds;
                    if (leftSeconds >= maxNurseSeconds) {
                        leftSeconds = maxNurseSeconds;
                        if (leftStartMillis) leftStartMillis = Date.now() - leftSeconds * 1000;
                        pauseLeftTimer();
                    } else if (leftStartMillis) {
                        leftStartMillis += diffSeconds * 1000;
                    }
                    timeLeft.textContent = leftSeconds < 0 ? '00:00' : formatTime(leftSeconds);
                } else if (currentTargetId === 'hour-right' && (rightSeconds !== 0 || rightTimerInterval)) {
                    rightSeconds -= diffSeconds;
                    if (rightSeconds >= maxNurseSeconds) {
                        rightSeconds = maxNurseSeconds;
                        if (rightStartMillis) rightStartMillis = Date.now() - rightSeconds * 1000;
                        pauseRightTimer();
                    } else if (rightStartMillis) {
                        rightStartMillis += diffSeconds * 1000;
                    }
                    timeRight.textContent = rightSeconds < 0 ? '00:00' : formatTime(rightSeconds);
                }
            } else {
                if (currentTargetId === 'hour-left') leftStartDate = inferDateKeyForTime(newTimeStr);
                else if (currentTargetId === 'hour-right') rightStartDate = inferDateKeyForTime(newTimeStr);
            }
        }

        targetEl.textContent = `${formattedH}:${formattedM}`;

        // Update the next feeding time calculation based on the earliest active timer
        if (currentTargetId === 'hour-left' || currentTargetId === 'hour-right' || currentTargetId === 'hour-bottle') {
            const hl = document.getElementById('hour-left').textContent;
            const hr = document.getElementById('hour-right').textContent;
            const hb = document.getElementById('hour-bottle');
            const hbText = hb ? hb.textContent : '--:--';

            const candidates = [];
            if (hl !== '--:--') candidates.push(buildDateFromDayAndTime(leftStartDate || inferDateKeyForTime(hl), hl));
            if (hr !== '--:--') candidates.push(buildDateFromDayAndTime(rightStartDate || inferDateKeyForTime(hr), hr));
            if (hbText !== '--:--') candidates.push(buildDateFromDayAndTime(inferDateKeyForTime(hbText), hbText));

            if (candidates.length > 0) {
                candidates.sort((a, b) => a - b);
                const newest = candidates[candidates.length - 1];
                const recentCandidates = candidates.filter(dt => (newest - dt) <= 12 * 60 * 60 * 1000);
                const chosen = recentCandidates[0];

                lastFeedingStartTime = chosen;
                if (appSettings.autoNextFeeding !== false) countdownBaseTime = chosen;
                updateNextFeedingTime();
            }
        }
    }
    saveCurrentState();
    closeModal();
});

// --- Settings and i18n Logic ---
let currentLang = CONFIG.app.defaultLang;
let appSettings = {};

try {
    const savedSettings = JSON.parse(localStorage.getItem(CONFIG.storage.settingsKey));
    if (savedSettings && savedSettings.lang) currentLang = savedSettings.lang;
} catch(e) {}

// Initialize on load
loadCurrentState();

function saveSettings(settings) {
    localStorage.setItem(CONFIG.storage.settingsKey, JSON.stringify(settings));
}

function loadSettingsDirect() {
    const saved = localStorage.getItem(CONFIG.storage.settingsKey);
    let settings = {
        trackDurationQuantity: CONFIG.app.trackDurationQuantity !== undefined ? CONFIG.app.trackDurationQuantity : true,
        lang: CONFIG.app.defaultLang,
        theme: CONFIG.app.defaultTheme,
        fontSize: CONFIG.app.defaultFontSize,
        defaultTab: CONFIG.app.defaultTab,
        cloudColor: CONFIG.app.defaultCloudColor,
        compactHistory: CONFIG.app.defaultCompactHistory !== undefined ? CONFIG.app.defaultCompactHistory : true,
        autoNextFeeding: true,
        showDiaper: true,
        showSleep: true
    };
    if (saved) {
        try {
            settings = { ...settings, ...JSON.parse(saved) };
        } catch (e) { }
    }
    return settings;
}

function loadSettings() {
    let settings = loadSettingsDirect();

    // Apply Settings
    currentLang = settings.lang;
    const settingsLangEl = document.getElementById('settings-lang');
    if (settingsLangEl) settingsLangEl.value = currentLang;
    
    const trackDurationEl = document.getElementById('settings-track-duration');
    if (trackDurationEl) trackDurationEl.checked = settings.trackDurationQuantity !== false;
    if (settings.trackDurationQuantity === false) {
        document.body.classList.add('no-duration-tracking');
    } else {
        document.body.classList.remove('no-duration-tracking');
    }
    
    const inlineNotesEl = document.getElementById('settings-inline-notes');
    if (inlineNotesEl) inlineNotesEl.checked = settings.enableInlineNotes !== false;
    
    if (settings.enableInlineNotes === false) {
        document.body.classList.add('notes-disabled');
    } else {
        document.body.classList.remove('notes-disabled');
    }
    applyLanguage(currentLang);
    sortLanguageOptions();

    


    const themeEl = document.getElementById('settings-theme');
    if (themeEl) themeEl.checked = (settings.theme === 'light');
    applyTheme(settings.theme);

    const fontSizeEl = document.getElementById('settings-font-size');
    if (fontSizeEl) fontSizeEl.value = settings.fontSize || 'medium';
    applyFontSize(settings.fontSize || 'medium');


    const savedColor = settings.cloudColor || CONFIG.app.defaultCloudColor;
    document.querySelectorAll('.color-circle').forEach(btn => {
        if (btn.getAttribute('data-color').toUpperCase() === savedColor.toUpperCase()) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });
    applyCloudColor(savedColor);

    const defaultTabEl = document.getElementById('settings-default-tab');
    if (defaultTabEl) defaultTabEl.value = settings.defaultTab || CONFIG.app.defaultTab;

    const compactHistoryEl = document.getElementById('settings-compact-history');
    if (compactHistoryEl) compactHistoryEl.checked = settings.compactHistory !== false;

    const autoNextEl = document.getElementById('settings-auto-next');
    if (autoNextEl) {
        autoNextEl.checked = settings.autoNextFeeding !== false;
    }
    
    const showDiaperEl = document.getElementById('settings-show-diaper');
    if (showDiaperEl) showDiaperEl.checked = settings.showDiaper !== false;
    const showSleepEl = document.getElementById('settings-show-sleep');
    if (showSleepEl) showSleepEl.checked = settings.showSleep !== false;

    const sectionDiaper = document.getElementById('section-diaper');
    if (sectionDiaper) sectionDiaper.style.display = settings.showDiaper !== false ? 'flex' : 'none';
    const sectionSleep = document.getElementById('section-sleep');
    if (sectionSleep) sectionSleep.style.display = settings.showSleep !== false ? 'flex' : 'none';
    
    appSettings = settings;

    // Switch to the default tab on load
    const targetBtn = document.querySelector('.nav-item[data-target="' + settings.defaultTab + '"]');
    if (targetBtn && !targetBtn.classList.contains('active')) {
        targetBtn.click();
    }
}


function applyFontSize(size) {
    document.documentElement.classList.remove('font-small', 'font-medium', 'font-large');
    if (size === 'small') document.documentElement.classList.add('font-small');
    else if (size === 'large') document.documentElement.classList.add('font-large');
    else document.documentElement.classList.add('font-medium');
}

function applyTheme(theme) {
    if (theme === 'light') {
        document.body.classList.add('light-theme');
    } else {
        document.body.classList.remove('light-theme');
    }
}

function applyCloudColor(hex) {
    if (!hex) return;
    hex = hex.replace('#', '');
    if (hex.length === 3) {
        hex = hex.split('').map(c => c + c).join('');
    }
    const r = parseInt(hex.substring(0, 2), 16);
    const g = parseInt(hex.substring(2, 4), 16);
    const b = parseInt(hex.substring(4, 6), 16);
    document.documentElement.style.setProperty('--cloud-color-rgb', `${r}, ${g}, ${b}`);

    const darkR = Math.floor(r * 0.20 + 35);
    const darkG = Math.floor(g * 0.20 + 35);
    const darkB = Math.floor(b * 0.20 + 40);
    document.documentElement.style.setProperty('--bg-color-dark', `rgb(${darkR}, ${darkG}, ${darkB})`);
}

function getTranslation(key) {
    return TRANSLATIONS[currentLang] && TRANSLATIONS[currentLang][key] ? TRANSLATIONS[currentLang][key] : TRANSLATIONS['es'][key];
}

function applyLanguage(lang) {
    const elements = document.querySelectorAll('[data-i18n]');
    elements.forEach(el => {
        const key = el.getAttribute('data-i18n');
        if (TRANSLATIONS[lang] && TRANSLATIONS[lang][key]) {
            el.textContent = TRANSLATIONS[lang][key];
        } else if (TRANSLATIONS['es'][key]) {
            el.textContent = TRANSLATIONS['es'][key]; // fallback to es
        }
    });

    const placeholders = document.querySelectorAll('[data-i18n-placeholder]');
    placeholders.forEach(el => {
        const key = el.getAttribute('data-i18n-placeholder');
        if (TRANSLATIONS[lang] && TRANSLATIONS[lang][key]) {
            el.placeholder = TRANSLATIONS[lang][key];
        } else if (TRANSLATIONS['es'][key]) {
            el.placeholder = TRANSLATIONS['es'][key]; // fallback to es
        }
    });

    // Refresh history if we are currently looking at it
    const activeView = document.querySelector('.view.active');
    if (activeView && activeView.id === 'view-historial') {
        renderHistory();
    }
}

function sortLanguageOptions() {
    const langSelect = document.getElementById('settings-lang');
    if (!langSelect) return;
    
    const defaultLang = CONFIG.app.defaultLang || 'en';
    const otherLang = defaultLang === 'en' ? 'es' : 'en';

    let options = Array.from(langSelect.options);
    options = options.filter(o => o.value !== 'separator');

    const defaultOpt = options.find(o => o.value === defaultLang);
    const otherOpt = options.find(o => o.value === otherLang);
    
    const restOpts = options.filter(o => o.value !== defaultLang && o.value !== otherLang);
    restOpts.sort((a, b) => a.text.localeCompare(b.text));

    langSelect.innerHTML = '';

    if (defaultOpt) langSelect.appendChild(defaultOpt);
    if (otherOpt) langSelect.appendChild(otherOpt);

    if (restOpts.length > 0) {
        const separator = document.createElement('option');
        separator.disabled = true;
        separator.text = '──────────';
        separator.value = 'separator';
        langSelect.appendChild(separator);
        
        restOpts.forEach(o => langSelect.appendChild(o));
    }
    
    langSelect.value = currentLang;
}

// Event Listeners for Settings
const trackDurationElSettings = document.getElementById('settings-track-duration');
if (trackDurationElSettings) {
    trackDurationElSettings.addEventListener('change', (e) => {
        updateSettingsStorage();
        if (!e.target.checked) {
            document.body.classList.add('no-duration-tracking');
        } else {
            document.body.classList.remove('no-duration-tracking');
        }
    });
}
document.getElementById('settings-lang').addEventListener('change', (e) => {
    currentLang = e.target.value;
    applyLanguage(currentLang);
    updateSettingsStorage();
    updateNextFeedingTime();
});


document.getElementById('settings-inline-notes').addEventListener('change', (e) => {
    updateSettingsStorage();
    if (e.target.checked) {
        document.body.classList.remove('notes-disabled');
    } else {
        document.body.classList.add('notes-disabled');
    }
});


document.getElementById('settings-font-size').addEventListener('change', (e) => {
    applyFontSize(e.target.value);
    updateSettingsStorage();
});

document.getElementById('settings-theme').addEventListener('change', (e) => {
    const theme = e.target.checked ? 'light' : 'dark';
    applyTheme(theme);
    updateSettingsStorage();
});

document.getElementById('settings-default-tab').addEventListener('change', (e) => {
    updateSettingsStorage();
});

document.getElementById('settings-compact-history').addEventListener('change', (e) => {
    updateSettingsStorage();
    if (document.querySelector('.view.active') && document.querySelector('.view.active').id === 'view-historial') {
        renderHistory();
    }
});

const autoNextElSettings = document.getElementById('settings-auto-next');
if (autoNextElSettings) {
    autoNextElSettings.addEventListener('change', (e) => {
        updateSettingsStorage();
        // Dynamically update play button visibility
        updatePlayButtonState();
    });
}

const showDiaperElSettings = document.getElementById('settings-show-diaper');
if (showDiaperElSettings) {
    showDiaperElSettings.addEventListener('change', (e) => {
        const sectionDiaper = document.getElementById('section-diaper');
        if (sectionDiaper) sectionDiaper.style.display = e.target.checked ? 'flex' : 'none';
        updateSettingsStorage();
    });
}

const showSleepElSettings = document.getElementById('settings-show-sleep');
if (showSleepElSettings) {
    showSleepElSettings.addEventListener('change', (e) => {
        const sectionSleep = document.getElementById('section-sleep');
        if (sectionSleep) sectionSleep.style.display = e.target.checked ? 'flex' : 'none';
        updateSettingsStorage();
    });
}

// Permission buttons
const btnPermAlarms = document.getElementById('btn-perm-alarms');
const btnPermNotif = document.getElementById('btn-perm-notif');

if (btnPermAlarms) {
    btnPermAlarms.addEventListener('click', () => {
        if (isNative()) {
            const sysAlarm = getSysAlarm();
            if (sysAlarm) {
                sysAlarm.openExactAlarmSettings().catch(e => console.error(e));
            }
        }
    });
}

if (btnPermNotif) {
    btnPermNotif.addEventListener('click', async () => {
        if (isNative()) {
            const sysAlarm = getSysAlarm();
            if (sysAlarm) {
                sysAlarm.openNotificationSettings().catch(e => console.error(e));
            }

            const localNotif = getLocalNotif();
            if (localNotif) {
                localNotif.requestPermissions().catch(e => console.error(e));
            }
        }
    });
}

document.querySelectorAll('.color-circle').forEach(btn => {
    btn.addEventListener('click', (e) => {
        const color = btn.getAttribute('data-color');

        document.querySelectorAll('.color-circle').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');

        applyCloudColor(color);
        updateSettingsStorage(color);
    });
});

function updateSettingsStorage(overrideColor = null) {
    let cloudColor = overrideColor;
    if (!cloudColor) {
        const activeBtn = document.querySelector('.color-circle.active');
        cloudColor = activeBtn ? activeBtn.getAttribute('data-color') : CONFIG.app.defaultCloudColor;
    }

    const trackDurationEl = document.getElementById('settings-track-duration');
    const newSettings = {
        trackDurationQuantity: trackDurationEl ? trackDurationEl.checked : true,
        enableInlineNotes: document.getElementById('settings-inline-notes') ? document.getElementById('settings-inline-notes').checked : true,
        lang: document.getElementById('settings-lang').value,
        theme: document.getElementById('settings-theme').checked ? 'light' : 'dark',
        fontSize: document.getElementById('settings-font-size') ? document.getElementById('settings-font-size').value : 'medium',
        defaultTab: document.getElementById('settings-default-tab').value,
        cloudColor: cloudColor,
        compactHistory: document.getElementById('settings-compact-history').checked,
        autoNextFeeding: document.getElementById('settings-auto-next') ? document.getElementById('settings-auto-next').checked : true,
        showDiaper: document.getElementById('settings-show-diaper') ? document.getElementById('settings-show-diaper').checked : true,
        showSleep: document.getElementById('settings-show-sleep') ? document.getElementById('settings-show-sleep').checked : true
    };
    appSettings = newSettings;
    saveSettings(newSettings);
}

const infoAlarmModal = document.getElementById('info-alarm-modal');
const btnInfoAlarmOk = document.getElementById('btn-info-alarm-ok');
const btnInfoAlarm = document.getElementById('btn-info-alarm');

if (btnInfoAlarm && infoAlarmModal && btnInfoAlarmOk) {
    btnInfoAlarm.addEventListener('click', (e) => {
        e.stopPropagation();
        infoAlarmModal.classList.add('active');
    });
    btnInfoAlarmOk.addEventListener('click', () => {
        infoAlarmModal.classList.remove('active');
    });
}

const bugModal = document.getElementById('bug-modal');
const bugDescription = document.getElementById('bug-description');
const btnReportBug = document.getElementById('btn-report-bug');
const bugCancel = document.getElementById('bug-cancel');
const bugSend = document.getElementById('bug-send');

btnReportBug.addEventListener('click', () => {
    bugDescription.value = '';
    bugModal.classList.add('active');
    setTimeout(() => bugDescription.focus(), 100);
});

bugCancel.addEventListener('click', () => {
    bugModal.classList.remove('active');
});

bugSend.addEventListener('click', () => {
    const desc = bugDescription.value.trim();
    if (!desc) return;

    bugSend.textContent = 'Enviando...';
    bugSend.disabled = true;

    const templateParams = {
        title: 'Reporte de Bug',
        name: 'Usuario Teta Brick',
        time: new Date().toLocaleString(),
        message: desc,
        email: 'noreply@tetabrick.app'
    };

    // Enviar correo con EmailJS
    emailjs.send('service_lj04q27', 'template_378ihes', templateParams)
        .then(() => {
            alert('¡Error reportado! Gracias por avisar.');
            bugModal.classList.remove('active');
        })
        .catch((err) => {
            alert('Hubo un problema al enviar el reporte. Por favor, revisa la conexión o la configuración de EmailJS.');
            console.error('EmailJS Error:', err);
        })
        .finally(() => {
            bugSend.textContent = 'Enviar';
            bugSend.disabled = false;
        });
});

bugModal.addEventListener('click', (e) => {
    if (e.target === bugModal) bugModal.classList.remove('active');
});

// Load settings on startup
window.addEventListener('DOMContentLoaded', () => {
    const platform = Capacitor.getPlatform();
    if (platform !== 'android') {
        const androidPerms = document.getElementById('android-permissions-section');
        if (androidPerms) {
            androidPerms.style.display = 'none';
        }
    }

    setupAllWheelPickers();
    loadSettings();
});

/* --- Wheel Picker Logic --- */
function setupAllWheelPickers() {
    document.querySelectorAll('.wheel-picker').forEach(pickerEl => {
        const min = parseInt(pickerEl.getAttribute('data-min') || '0');
        const max = parseInt(pickerEl.getAttribute('data-max') || '59');
        const targetId = pickerEl.getAttribute('data-target');
        const hiddenInput = document.getElementById(targetId);
        
        const isMini = pickerEl.classList.contains('mini-wheel');
        const itemHeight = isMini ? 40 : 50;
        
        const range = [];
        for(let i=min; i<=max; i++) range.push(i);
        
        pickerEl.innerHTML = '';
        // Add top padding
        pickerEl.insertAdjacentHTML('beforeend', `<div class="wheel-padding" style="height: ${itemHeight}px;"></div>`);
        
        const numBlocks = 5;
        for(let b=0; b<numBlocks; b++) {
            for(let i=0; i<range.length; i++) {
                const val = range[i].toString().padStart(2, '0');
                pickerEl.insertAdjacentHTML('beforeend', `<div class="wheel-item" data-val="${val}">${val}</div>`);
            }
        }
        
        // Add bottom padding
        pickerEl.insertAdjacentHTML('beforeend', `<div class="wheel-padding" style="height: ${itemHeight}px;"></div>`);
        
        const blockHeight = range.length * itemHeight;
        
        pickerEl.setValue = (val) => {
            val = parseInt(val);
            if (isNaN(val)) val = min;
            let idx = val - min;
            if (idx < 0) idx = 0;
            const targetScroll = (2 * blockHeight) + (idx * itemHeight);
            pickerEl.scrollTo({ top: targetScroll, behavior: 'instant' });
            if (hiddenInput && hiddenInput.value !== val.toString().padStart(2, '0')) {
                const originalSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
                originalSetter.call(hiddenInput, val.toString().padStart(2, '0'));
                hiddenInput.dispatchEvent(new Event('input'));
            }
        };

        let isScrolling = null;
        pickerEl.addEventListener('scroll', () => {
            clearTimeout(isScrolling);
            isScrolling = setTimeout(() => {
                const st = pickerEl.scrollTop;
                const centerIdx = Math.round(st / itemHeight);
                
                const currentBlock = Math.floor(centerIdx / range.length);
                const localIdx = centerIdx % range.length;
                
                if (currentBlock <= 0 || currentBlock >= numBlocks - 1) {
                    const targetScroll = (2 * blockHeight) + (localIdx * itemHeight);
                    pickerEl.scrollTo({ top: targetScroll, behavior: 'instant' });
                }
                
                const actualVal = range[localIdx].toString().padStart(2, '0');
                if (hiddenInput && hiddenInput.value !== actualVal) {
                    const originalSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
                    originalSetter.call(hiddenInput, actualVal);
                    hiddenInput.dispatchEvent(new Event('input'));
                }
            }, 150);
        });

        // Drag to scroll for non-touch devices (Windows/Mouse)
        let isDragging = false;
        let startY;
        let scrollTop;
        pickerEl.addEventListener('pointerdown', (e) => {
            isDragging = true;
            startY = e.pageY;
            scrollTop = pickerEl.scrollTop;
            pickerEl.style.scrollSnapType = 'none'; // Disable snapping while dragging
            pickerEl.setPointerCapture(e.pointerId);
        });
        pickerEl.addEventListener('pointerup', (e) => {
            if (!isDragging) return;
            isDragging = false;
            pickerEl.style.scrollSnapType = 'y mandatory';
            pickerEl.releasePointerCapture(e.pointerId);
            
            // Trigger snap by doing a tiny programmatic scroll
            pickerEl.scrollBy(0, 1);
            pickerEl.scrollBy(0, -1);
        });
        pickerEl.addEventListener('pointercancel', (e) => {
            if (!isDragging) return;
            isDragging = false;
            pickerEl.style.scrollSnapType = 'y mandatory';
        });
        pickerEl.addEventListener('pointermove', (e) => {
            if (!isDragging) return;
            e.preventDefault();
            const y = e.pageY;
            const walk = (y - startY) * 1.5; // Scroll speed multiplier
            pickerEl.scrollTop = scrollTop - walk;
        });

        // Initialize value if hidden input has one
        if (hiddenInput && hiddenInput.value) {
            pickerEl.setValue(hiddenInput.value);
        } else {
            pickerEl.setValue(min);
        }

        // Overwrite hiddenInput setter to allow script to control picker
        if (hiddenInput) {
            const originalSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
            Object.defineProperty(hiddenInput, "value", {
                set: function(val) {
                    originalSetter.call(this, val);
                    if (!this._isUpdating) {
                        this._isUpdating = true;
                        pickerEl.setValue(val);
                        this._isUpdating = false;
                    }
                },
                get: function() {
                    return Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").get.call(this);
                }
            });
        }

        // When modals open (element becomes visible), ensure scroll position is correct
        const observer = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (entry.isIntersecting && hiddenInput) {
                    pickerEl.setValue(hiddenInput.value);
                }
            });
        });
        observer.observe(pickerEl);
    });
}



// --- Inline Note Logic ---
let activeNoteType = null;
let pendingNotes = JSON.parse(localStorage.getItem('babyLogPendingNotes')) || { breast: '', bottle: '', diaper: '', sleep: '' };

function savePendingNotes() {
    localStorage.setItem('babyLogPendingNotes', JSON.stringify(pendingNotes));
}

window.openNoteModal = function(type) {
    activeNoteType = type;
    const textInput = document.getElementById('modal-note-text');
    let realType = type;
    textInput.value = pendingNotes[realType] || '';
    document.getElementById('modal-note').classList.add('active');
    textInput.focus();
}

window.closeNoteModal = function() {
    document.getElementById('modal-note').classList.remove('active');
    activeNoteType = null;
}

window.saveInlineNote = function() {
    const textInput = document.getElementById('modal-note-text');
    if (!textInput) return;
    const text = textInput.value.trim();
    const type = activeNoteType;
    if (!type) return;

    let realType = type;
    pendingNotes[realType] = text;
    savePendingNotes();
    window.closeNoteModal();

    if (type === 'diaper') {
        const timeDiaper = document.getElementById('time-diaper');
        if (timeDiaper && timeDiaper.textContent === '--:--') {
            document.getElementById('btn-diaper').click();
        }
    } else if (type === 'sleep') {
        const timeSleepStart = document.getElementById('time-sleep-start');
        if (timeSleepStart && timeSleepStart.textContent === '--:--') {
            document.getElementById('btn-sleep').click();
        }
    } else if (type === 'bottle') {
        const hourBottle = document.getElementById('hour-bottle');
        if (hourBottle && hourBottle.textContent === '--:--') {
            document.getElementById('btn-bottle').click();
        }
    } else if (type === 'breast_left') {
        const hourLeft = document.getElementById('hour-left');
        if (hourLeft && hourLeft.textContent === '--:--') {
            document.getElementById('btn-left').click();
        }
    } else if (type === 'breast_right') {
        const hourRight = document.getElementById('hour-right');
        if (hourRight && hourRight.textContent === '--:--') {
            document.getElementById('btn-right').click();
        }
    }
};

document.addEventListener('DOMContentLoaded', () => {
    const noteLeft = document.getElementById('btn-note-left');
    const noteRight = document.getElementById('btn-note-right');
    const noteBottle = document.getElementById('btn-note-bottle');
    const noteDiaper = document.getElementById('btn-note-diaper');
    const noteSleep = document.getElementById('btn-note-sleep');

    if (noteLeft) noteLeft.addEventListener('click', () => window.openNoteModal('breast_left'));
    if (noteRight) noteRight.addEventListener('click', () => window.openNoteModal('breast_right'));
    if (noteBottle) noteBottle.addEventListener('click', () => window.openNoteModal('bottle'));
    if (noteDiaper) noteDiaper.addEventListener('click', () => window.openNoteModal('diaper'));
    if (noteSleep) noteSleep.addEventListener('click', () => window.openNoteModal('sleep'));
});

window.resetBottleHour = function(e) {
    if (e) e.stopPropagation();
    
    document.getElementById('hour-bottle').textContent = '--:--';
    saveCurrentState();
};
window.resetDiaperTime = function(e) {
    if (e) e.stopPropagation();
    
    document.getElementById('time-diaper').textContent = '--:--';
    saveCurrentState();
};
window.resetSleepStart = function(e) {
    if (e) e.stopPropagation();
    
    document.getElementById('time-sleep-start').textContent = '--:--';
    saveCurrentState();
};
window.resetSleepEnd = function(e) {
    if (e) e.stopPropagation();
    
    document.getElementById('time-sleep-end').textContent = '--:--';
    saveCurrentState();
};


window.openDailyNoteModal = function(dayKey, event) {
    if (event) event.stopPropagation();
    const dailyNotes = JSON.parse(localStorage.getItem('babyLogDailyNotes')) || {};
    document.getElementById('modal-daily-note-text').value = dailyNotes[dayKey] || '';
    document.getElementById('modal-daily-note-day').value = dayKey;
    document.getElementById('modal-daily-note').classList.add('active');
    document.getElementById('modal-daily-note-text').focus();
};

window.saveDailyNote = function() {
    const dayKey = document.getElementById('modal-daily-note-day').value;
    const text = document.getElementById('modal-daily-note-text').value.trim();
    const dailyNotes = JSON.parse(localStorage.getItem('babyLogDailyNotes')) || {};
    if (text === '') {
        delete dailyNotes[dayKey];
    } else {
        dailyNotes[dayKey] = text;
    }
    localStorage.setItem('babyLogDailyNotes', JSON.stringify(dailyNotes));
    document.getElementById('modal-daily-note').classList.remove('active');
    renderHistory();
};
