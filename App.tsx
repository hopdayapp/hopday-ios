import { useCallback, useEffect, useRef, useState } from "react";
import { Animated, BackHandler, Easing, Linking, PermissionsAndroid, Platform, Pressable, StatusBar, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView, WebViewMessageEvent } from "react-native-webview";
import type { ShouldStartLoadRequest } from "react-native-webview/lib/WebViewTypes";
import * as WebBrowser from "expo-web-browser";
import * as Sharing from "expo-sharing";
import { File, Paths } from "expo-file-system";
import * as SplashScreen from "expo-splash-screen";
import * as AppleAuthentication from "expo-apple-authentication";
import * as Crypto from "expo-crypto";
import * as Haptics from "expo-haptics";
import * as StoreReview from "expo-store-review";
import { ExpoSpeechRecognitionModule } from "expo-speech-recognition";
import * as Notifications from "expo-notifications";
import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import type { DayProps } from "./widgets/HopdayWidgets";

/* iPhone-only parts (Home Screen widgets, Live Activity, Apple Health) load only on iPhone */
const IOS = Platform.OS === "ios";
const EW: any = IOS ? require("expo-widgets") : null;
const HW: any = IOS ? require("./widgets/HopdayWidgets") : null;
const HK: any = IOS ? require("@kingstinct/react-native-healthkit") : null;
/* Android: steps come from Health Connect (built into Android 14+, an app from Google Play on older phones) */
const HC: any = IOS ? null : require("react-native-health-connect");

SplashScreen.preventAutoHideAsync().catch(() => {});

/* Location in the background (only if the traveller turns it on in Hopday, and the page only starts it during a trip):
   every few minutes or 150 m the phone sends where it is, so the "time to leave" notice counts from there.
   The key is random and saved by the page on this phone's push_tokens row; the server deletes locations after 6 hours. */
const BG_TASK = "hopday-bg-location";
const LOC_URL = "https://yonkisqhwyquydvjjwqq.supabase.co/functions/v1/loc";
const keyFile = () => new File(Paths.document, "bgloc-key.txt");
const readKey = () => { try { const f = keyFile(); return f.exists ? f.textSync().trim() : ""; } catch { return ""; } };
const writeKey = (k: string) => { try { const f = keyFile(); if (!f.exists) f.create(); f.write(k); } catch {} };
/* The places noted in the last 12 hours also stay on this phone (never sent anywhere), so when you open Hopday
   it can check you in at the stops you passed while the app was closed. Cleared when the switch is turned off. */
const TRAIL_MS = 12 * 3600e3;
const trailFile = () => new File(Paths.document, "bgloc-trail.json");
const readTrail = (): any[] => { try { const f = trailFile(); const a = f.exists ? JSON.parse(f.textSync() || "[]") : []; return Array.isArray(a) ? a : []; } catch { return []; } };
const addTrail = (locs: any[]) => {
  try {
    const now = Date.now(), a = readTrail().filter((x) => x && now - x.t < TRAIL_MS);
    for (const l of locs) { const c = l?.coords; if (!c || !(c.accuracy <= 150)) continue;
      a.push({ t: Math.round(l.timestamp || now), lat: +c.latitude.toFixed(5), lng: +c.longitude.toFixed(5), acc: Math.round(c.accuracy) }); }
    const f = trailFile(); if (!f.exists) f.create(); f.write(JSON.stringify(a.slice(-400)));
  } catch {}
};
const clearTrail = () => { try { const f = trailFile(); if (f.exists) f.delete(); } catch {} };
TaskManager.defineTask(BG_TASK, async ({ data, error }: any) => {
  if (error) return;
  const locs = data?.locations; if (!Array.isArray(locs) || !locs.length) return;
  addTrail(locs);
  const l = locs[locs.length - 1], k = readKey(); if (!/^[0-9a-f]{32}$/.test(k)) return;
  try {
    const r = await fetch(LOC_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ k, lat: l.coords.latitude, lng: l.coords.longitude, acc: l.coords.accuracy }) });
    const j = await r.json().catch(() => ({}));
    if (j && j.stop) await Location.stopLocationUpdatesAsync(BG_TASK).catch(() => {});
  } catch {}
});
const bgRunning = () => Location.hasStartedLocationUpdatesAsync(BG_TASK).catch(() => false);
async function bgLocStatus() {
  const fg = await Location.getForegroundPermissionsAsync(), bg = await Location.getBackgroundPermissionsAsync();
  return { always: bg.status === "granted", denied: fg.status === "denied" || (bg.status === "denied" && bg.canAskAgain === false), running: await bgRunning() };
}
async function bgLocStart(o: any) {
  const k = String(o?.key || ""); if (!/^[0-9a-f]{32}$/.test(k)) throw new Error("bad key");
  let fg = await Location.getForegroundPermissionsAsync();
  if (fg.status !== "granted" && o?.ask) fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== "granted") return { always: false, running: false };
  let bg = await Location.getBackgroundPermissionsAsync();
  if (bg.status !== "granted" && o?.ask) bg = await Location.requestBackgroundPermissionsAsync();
  if (bg.status !== "granted") return { always: false, running: false };
  writeKey(k);
  // updates started by an older build kept iOS's automatic pause: restart them once with the settings below
  const optsFile = new File(Paths.document, "bgloc-opts.txt"); let optsV = ""; try { optsV = optsFile.exists ? optsFile.textSync().trim() : ""; } catch {}
  if (optsV !== "2" && (await bgRunning())) await Location.stopLocationUpdatesAsync(BG_TASK).catch(() => {});
  try { if (!optsFile.exists) optsFile.create(); optsFile.write("2"); } catch {}
  if (!(await bgRunning())) await Location.startLocationUpdatesAsync(BG_TASK, {
    accuracy: Location.Accuracy.Balanced, distanceInterval: 150, timeInterval: 5 * 60e3,
    deferredUpdatesInterval: 5 * 60e3, deferredUpdatesDistance: 150, pausesUpdatesAutomatically: false,   // iOS was pausing for good once you stood still (e.g. after landing)
    activityType: Location.ActivityType.Fitness, showsBackgroundLocationIndicator: false,
    foregroundService: { notificationTitle: String(o?.title || "Hopday").slice(0, 60), notificationBody: String(o?.body || "").slice(0, 120), notificationColor: "#FFB020" },
  });
  return { always: true, running: true };
}
async function bgLocStop(o?: any) { if (await bgRunning()) await Location.stopLocationUpdatesAsync(BG_TASK); if (o?.clear) clearTrail(); return true; }
function bgLocTrail(o: any) { const since = Math.max(Number(o?.since) || 0, Date.now() - TRAIL_MS); return readTrail().filter((x) => x && x.t >= since); }

/* Speech to text with the phone's own recogniser (Apple / Google): the web page's speech API is blocked inside apps */
const SPEECH_OK = (() => { try { return IOS ? !!ExpoSpeechRecognitionModule : !!ExpoSpeechRecognitionModule.isRecognitionAvailable(); } catch { return false; } })();

const HOME = "https://hopday.app/";
const HOSTS = ["hopday.app", "www.hopday.app"];
const AUTH_CALLBACK = "hopday://auth";
const NAVY = "#14213D";

/* What the web app sees inside the iPhone app: window.HopdayNative */
const BRIDGE = `
(function(){
  /* tell the app as soon as the page has drawn, so the logo cover can go (the page then shows its own logo animation) */
  if (!window.__hdPainted) { window.__hdPainted = 1;
    var painted = function(){ try { window.ReactNativeWebView.postMessage(JSON.stringify({ id: 0, type: "painted", data: {} })); } catch (e) {} };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", painted); else painted(); }
  if (window.HopdayNative) return;
  var n = 0, waiting = {};
  function call(type, data){
    return new Promise(function(resolve, reject){
      var id = ++n; waiting[id] = {resolve: resolve, reject: reject};
      window.ReactNativeWebView.postMessage(JSON.stringify({id: id, type: type, data: data || {}}));
    });
  }
  window.__hnReply = function(id, ok, value){ var w = waiting[id]; if (!w) return; delete waiting[id]; ok ? w.resolve(value) : w.reject(new Error(value || "failed")); };
  window.HopdayNative = {
    platform: "${Platform.OS}",
    version: 6,
    speech: ${SPEECH_OK},
    /* steps walked on a day ("YYYY-MM-DD", the phone's own time zone) from Apple Health (iPhone) or Health Connect (Android) */
    steps: function(date){ return call("steps", {date: date}); },
    /* opens the iPhone share menu with a file (data URL: picture, CSV, PDF, calendar) */
    shareFile: function(dataUrl, name){ return call("shareFile", {dataUrl: dataUrl, name: name}); },
    /* Sign in with Apple: returns {token, nonce, name, email} for Supabase signInWithIdToken */
    appleSignIn: ${IOS ? 'function(){ return call("appleSignIn", {}); }' : "undefined"},
    /* a small tap you can feel: "tap" | "select" | "success" | "warning" | "error" */
    haptic: function(kind){ return call("haptic", {kind: kind}).catch(function(){}); },
    /* Apple's own "Enjoying Hopday?" rating prompt (Apple decides if and when it shows) */
    askReview: function(){ return call("askReview", {}); },
    /* push notifications: status() -> {status, canAsk}; register(ask) -> {status, token} (token = Expo push token) */
    push: { status: function(){ return call("pushStatus", {}); }, register: function(ask){ return call("pushRegister", {ask: !!ask}); } },
    /* opens a web page in a sheet inside the app instead of leaving to Safari */
    openLink: function(url){ return call("openLink", {url: url}); },
    /* the day for the Home/Lock Screen widget and the Live Activity: {timeline:[{at, props}], live: props|null, liveOn: bool} */
    tripStatus: ${IOS ? 'function(s){ return call("tripStatus", s || {}); }' : "undefined"},
    /* optional location in the background during a trip: status() -> {always, denied, running}; start({key, ask, title, body}) -> {always, running}; stop() */
    bgLocation: { status: function(){ return call("bgLocStatus", {}); }, start: function(o){ return call("bgLocStart", o || {}); }, stop: function(o){ return call("bgLocStop", o || {}); }, trail: function(o){ return call("bgLocTrail", o || {}); } },
    /* Android only: asks for a phone permission before the page uses it ("location" | "camera" | "microphone") */
    askPermission: ${IOS ? "undefined" : 'function(kind){ return call("askPermission", {kind: kind}); }'}
  };
  /* the page's SpeechRecognition, answered by the phone's own recogniser */
  if (${SPEECH_OK}) {
    var cur = null, finals = [];
    var fire = function(s, name, ev){ ev = ev || {}; ev.type = name; var h = s["on" + name]; if (h) { try { h.call(s, ev); } catch(e) {} } };
    var NSR = function(){ this.lang = ""; this.interimResults = false; this.continuous = false; this.maxAlternatives = 1; };
    NSR.prototype.start = function(){
      var s = this; cur = s; finals = [];
      call("speechStart", {lang: s.lang || "", interim: !!s.interimResults, continuous: !!s.continuous}).catch(function(e){
        if (cur !== s) return; cur = null;
        fire(s, "error", {error: /denied|not-allowed/i.test(String(e && e.message)) ? "not-allowed" : "audio-capture", message: String(e && e.message || "")});
        fire(s, "end");
      });
    };
    NSR.prototype.stop = function(){ call("speechStop", {}).catch(function(){}); };
    NSR.prototype.abort = function(){ call("speechAbort", {}).catch(function(){}); };
    NSR.prototype.addEventListener = function(){};
    NSR.prototype.removeEventListener = function(){};
    var res = function(t, fin){ var r = [{transcript: t, confidence: 1}]; r.isFinal = fin; r.item = function(i){ return r[i]; }; return r; };
    window.__hnSpeech = function(type, p){
      var s = cur; if (!s) return;
      if (type === "result") {
        var t = (p && p.results && p.results[0] && p.results[0].transcript) || "";
        var list = finals.map(function(x){ return res(x, true); }), idx = finals.length;
        if (p && p.isFinal) { finals.push(t); list.push(res(t, true)); }
        else if (s.interimResults) list.push(res(t, false));
        else return;
        list.item = function(i){ return list[i]; };
        fire(s, "result", {resultIndex: idx, results: list});
      } else if (type === "error") {
        fire(s, "error", {error: (p && p.error) || "audio-capture", message: (p && p.message) || ""});
      } else if (type === "end") {
        cur = null; fire(s, "end");
      } else {
        fire(s, type);
      }
    };
    try { Object.defineProperty(window, "SpeechRecognition", {value: NSR, writable: true, configurable: true}); } catch(e) { window.SpeechRecognition = NSR; }
    try { Object.defineProperty(window, "webkitSpeechRecognition", {value: NSR, writable: true, configurable: true}); } catch(e) { window.webkitSpeechRecognition = NSR; }
    if (window.HopdayNative) window.HopdayNative.Speech = NSR;
  }
  var mark = function(){ if (document.documentElement) { document.documentElement.classList.add("in-ios-app"); document.documentElement.classList.add("in-" + "${Platform.OS}" + "-native"); } };
  mark(); document.addEventListener("DOMContentLoaded", mark);
  try { window.dispatchEvent(new Event("hopday-native")); } catch(e) {}
})();
true;
`;

function dayRange(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  const start = new Date(y, m - 1, d, 0, 0, 0, 0);
  const end = new Date(y, m - 1, d + 1, 0, 0, 0, 0);
  return { start, end };
}

async function haptic(kind: string) {
  if (kind === "success") return Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  if (kind === "warning") return Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
  if (kind === "error") return Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
  if (kind === "select") return Haptics.selectionAsync();
  return Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
}

/* ---- Push notifications (Expo Push Service → Apple) ---- */
const PROJECT_ID = "dccfb5a7-3585-4b63-8c9c-571e5645fd14";
/* a notification that arrives while Hopday is open still shows as a banner */
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});
async function pushStatus() {
  const p = await Notifications.getPermissionsAsync();
  return { status: p.status, canAsk: p.canAskAgain !== false };
}
/* ask = show Apple's "Allow notifications?" if it hasn't been answered yet. Returns {status, token} */
async function pushRegister(ask: boolean) {
  // Android 13+ only shows the permission prompt once a channel exists
  if (!IOS) { try { await Notifications.setNotificationChannelAsync("default", { name: "Hopday", importance: Notifications.AndroidImportance.HIGH, vibrationPattern: [0, 200, 120, 200] }); } catch (_) {} }
  let p = await Notifications.getPermissionsAsync();
  if (p.status !== "granted" && ask && p.canAskAgain !== false) p = await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowBadge: true, allowSound: true } });
  if (p.status !== "granted") return { status: p.status, token: null };
  const t = await Notifications.getExpoPushTokenAsync({ projectId: PROJECT_ID });
  return { status: p.status, token: t.data };
}
const notifUrl = (r: Notifications.NotificationResponse | null | undefined) => {
  const u = r?.notification?.request?.content?.data?.url;
  return typeof u === "string" && /^https:\/\/(www\.)?hopday\.app(\/|$)/i.test(u) ? u : null;
};

async function askReview() {
  if (!(await StoreReview.isAvailableAsync())) return false;
  await StoreReview.requestReview();
  return true;
}

/* map and phone links go to their own apps; other web pages open in a sheet inside Hopday */
function isAppLink(url: string) {
  return /^(tel|mailto|sms|maps|comgooglemaps|whatsapp):/i.test(url) || /^https:\/\/(maps\.apple\.com|maps\.google\.|www\.google\.[a-z.]+\/maps|goo\.gl\/maps|maps\.app\.goo\.gl|apps\.apple\.com|wa\.me)/i.test(url);
}
async function openLink(url: string) {
  if (!/^https?:\/\//i.test(url) || isAppLink(url)) { await Linking.openURL(url); return true; }
  await WebBrowser.openBrowserAsync(url, { presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET, controlsColor: "#2B4FD8", dismissButtonStyle: "done" });
  return true;
}

/* Widgets and the Lock Screen Live Activity */
const w = (x: any) => String(x || "").slice(0, 40);
const clean = (p: any): DayProps => ({
  mode: ["here", "going", "done", "idle"].includes(p?.mode) ? p.mode : "idle",
  trip: String(p?.trip || "").slice(0, 60), place: String(p?.place || "").slice(0, 80),
  from: Number(p?.from) || 0, until: Number(p?.until) || 0,
  next: String(p?.next || "").slice(0, 80), nextAt: Number(p?.nextAt) || 0,
  steps: Math.max(0, Math.round(Number(p?.steps) || 0)), note: String(p?.note || "").slice(0, 80),
  travel: ["walking", "transit", "taxi", "driving", "bicycling"].includes(p?.travel) ? p.travel : "walking",
  lHere: w(p?.lHere), lGoing: w(p?.lGoing), lLeft: w(p?.lLeft), lToGo: w(p?.lToGo), lNext: w(p?.lNext), lSteps: w(p?.lSteps), lLast: w(p?.lLast),
});
let lastLive = "";
async function tripStatus(data: any) {
  if (!IOS) return "none";
  const { TodayWidget, DayActivity } = HW; const { after } = EW;
  const timeline = Array.isArray(data?.timeline) ? data.timeline.slice(0, 40) : [];
  if (timeline.length) TodayWidget.updateTimeline(timeline.map((e: any) => ({ date: new Date(Number(e.at) || Date.now()), props: clean(e.props) })));
  else TodayWidget.updateSnapshot(clean(data?.now || {}));
  const running = DayActivity.getInstances();
  const live = data?.live && data?.liveOn !== false ? clean(data.live) : null;
  if (live && (live.mode === "here" || live.mode === "going") && live.until > Date.now() - 60000) {
    const key = JSON.stringify(live);
    if (key === lastLive && running.length) return "same";
    lastLive = key;
    const stale = new Date(Math.max(live.until, live.nextAt || 0) + 30 * 60000);
    if (running.length) { await running[0].update(live, stale); for (const r of running.slice(1)) await r.end("immediate"); return "updated"; }
    DayActivity.start(live, "hopday://", stale);
    return "started";
  }
  lastLive = "";
  for (const r of running) await r.end(data?.dayDone ? after(new Date(Date.now() + 15 * 60000)) : "immediate");
  return running.length ? "ended" : "none";
}

let healthAsked = false;
let hcReady = false;
async function stepsAndroid(date: string): Promise<number> {
  const { getSdkStatus, initialize, requestPermission, getGrantedPermissions, aggregateRecord, SdkAvailabilityStatus } = HC;
  const st = await getSdkStatus();
  if (st === SdkAvailabilityStatus.SDK_UNAVAILABLE) throw new Error("Health Connect isn't available on this phone");
  if (st === SdkAvailabilityStatus.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED) {
    Linking.openURL("market://details?id=com.google.android.apps.healthdata&url=healthconnect%3A%2F%2Fonboarding").catch(() => {});
    throw new Error("Install or update Health Connect to see your steps");
  }
  if (!hcReady) { hcReady = await initialize(); if (!hcReady) throw new Error("Health Connect isn't available on this phone"); }
  const has = (l: any[]) => (l || []).some((p) => p.recordType === "Steps" && p.accessType === "read");
  if (!has(await getGrantedPermissions())) {
    if (!healthAsked) { healthAsked = true; await requestPermission([{ accessType: "read", recordType: "Steps" }]); }
    if (!has(await getGrantedPermissions())) throw new Error("Steps permission not given");
  }
  const { start, end } = dayRange(date);
  const r = await aggregateRecord({ recordType: "Steps", timeRangeFilter: { operator: "between", startTime: start.toISOString(), endTime: end.toISOString() } });
  return Math.round(r?.COUNT_TOTAL ?? 0);
}
async function stepsFor(date: string): Promise<number> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("bad date");
  if (!IOS) return stepsAndroid(date);
  const { isHealthDataAvailable, requestAuthorization, queryStatisticsForQuantity } = HK;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("bad date");
  if (!(await isHealthDataAvailable())) throw new Error("Health isn't available on this device");
  if (!healthAsked) {
    await requestAuthorization({ toRead: ["HKQuantityTypeIdentifierStepCount"] });
    healthAsked = true;
  }
  const { start, end } = dayRange(date);
  const res = await queryStatisticsForQuantity("HKQuantityTypeIdentifierStepCount", ["cumulativeSum"], {
    filter: { date: { startDate: start, endDate: end } },
    unit: "count",
  });
  return Math.round(res.sumQuantity?.quantity ?? 0);
}

const EXT: Record<string, [string, string]> = {
  "image/png": ["png", "public.png"],
  "image/jpeg": ["jpg", "public.jpeg"],
  "text/csv": ["csv", "public.comma-separated-values-text"],
  "application/pdf": ["pdf", "com.adobe.pdf"],
  "text/calendar": ["ics", "public.calendar-event"],
  "text/plain": ["txt", "public.plain-text"],
};
async function shareFile(dataUrl: string, name?: string) {
  const m = /^data:([a-z]+\/[a-z0-9.+-]+)(?:;charset=[^;,]+)?;base64,(.+)$/i.exec(dataUrl || "");
  if (!m || !EXT[m[1].toLowerCase()]) throw new Error("this kind of file can't be shared");
  const [ext, uti] = EXT[m[1].toLowerCase()];
  const safe = (name || "hopday").replace(/[^a-z0-9-_]+/gi, "-").slice(0, 60) || "hopday";
  const file = new File(Paths.cache, `${safe}.${ext}`);
  if (file.exists) file.delete();
  file.create();
  file.write(m[2], { encoding: "base64" });
  await Sharing.shareAsync(file.uri, { mimeType: m[1], UTI: uti });
  return true;
}

/* Native Sign in with Apple. Supabase checks the token against the hashed nonce. */
async function appleSignIn() {
  if (!(await AppleAuthentication.isAvailableAsync())) throw new Error("Sign in with Apple isn't available on this device");
  const nonce = Array.from(Crypto.getRandomBytes(16), (b) => b.toString(16).padStart(2, "0")).join("");
  const hashed = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, nonce);
  try {
    const c = await AppleAuthentication.signInAsync({
      requestedScopes: [AppleAuthentication.AppleAuthenticationScope.FULL_NAME, AppleAuthentication.AppleAuthenticationScope.EMAIL],
      nonce: hashed,
    });
    if (!c.identityToken) throw new Error("Apple didn't return a sign-in token");
    const name = [c.fullName?.givenName, c.fullName?.familyName].filter(Boolean).join(" ");
    return { token: c.identityToken, nonce, name, email: c.email || "" };
  } catch (e: any) {
    if (e?.code === "ERR_REQUEST_CANCELED") return { cancelled: true };
    throw e;
  }
}

/* Android asks for location, camera and microphone at the moment the page first needs them */
const PERM: Record<string, string[]> = {
  location: [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION, PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION],
  camera: [PermissionsAndroid.PERMISSIONS.CAMERA],
  microphone: [PermissionsAndroid.PERMISSIONS.RECORD_AUDIO],
};
async function askPermission(kind: string): Promise<boolean> {
  if (IOS) return true;
  const list = PERM[kind];
  if (!list) throw new Error("unknown permission");
  const res = await PermissionsAndroid.requestMultiple(list as any);
  return list.some((p) => res[p as keyof typeof res] === PermissionsAndroid.RESULTS.GRANTED);
}

let lastText = "", sentFinal = false;
async function speechStart(d: any) {
  if (!SPEECH_OK) throw new Error("not available");
  const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
  if (!perm.granted) throw new Error("not-allowed: permission denied");
  lastText = ""; sentFinal = false;
  ExpoSpeechRecognitionModule.start({
    lang: String(d?.lang || "en-US"),
    interimResults: true,
    continuous: !!d?.continuous,
    addsPunctuation: true,
    maxAlternatives: 1,
    iosTaskHint: "dictation",
    iosCategory: { category: "playAndRecord", categoryOptions: ["defaultToSpeaker", "allowBluetooth"], mode: "measurement" },
  });
  return true;
}

export default function App() {
  return (
    <SafeAreaProvider>
      <Hopday />
    </SafeAreaProvider>
  );
}

function Hopday() {
  const insets = useSafeAreaInsets();
  const web = useRef<WebView>(null);
  const canGoBack = useRef(false);
  /* opened by tapping a notification: start on the screen it is about */
  const [uri, setUri] = useState(() => { try { return notifUrl(Notifications.getLastNotificationResponse()) || HOME; } catch { return HOME; } });
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  /* the Hopday logo, gently breathing, until the page has drawn */
  const [cover, setCover] = useState(true);
  const [fade] = useState(() => new Animated.Value(1)), [pulse] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    ]));
    loop.start(); return () => loop.stop();
  }, [pulse]);
  useEffect(() => { if (!cover) Animated.timing(fade, { toValue: 0, duration: 220, useNativeDriver: true }).start(); }, [cover, fade]);

  useEffect(() => {
    const t = setTimeout(() => SplashScreen.hideAsync().catch(() => {}), 4000);
    return () => clearTimeout(t);
  }, []);

  /* a tapped notification opens the screen it is about */
  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener((r) => {
      const u = notifUrl(r); if (!u) return;
      if (web.current) web.current.injectJavaScript(`location.href=${JSON.stringify(u)}; true;`); else setUri(u);
    });
    return () => sub.remove();
  }, []);

  /* a hopday.app link that opened the app: a trip invite shared on WhatsApp, a "plan ready" link, or on Android the
     privacy policy from the Health Connect permission screen. Open it inside the app. */
  useEffect(() => {
    const open = (u?: string | null) => { if (u && /^hopday:\/\//i.test(u)) u = HOME + u.replace(/^hopday:\/\/(open)?\/?/i, ""); // hopday://?invite=… from the web page
      if (!u || !/^https:\/\/(www\.)?hopday\.app(\/|$)/i.test(u)) return;
      if (web.current) web.current.injectJavaScript(`location.href=${JSON.stringify(u)}; true;`); else setUri(u); };
    Linking.getInitialURL().then(open).catch(() => {});
    const sub = Linking.addEventListener("url", (e) => open(e.url));
    return () => sub.remove();
  }, []);

  /* Android back button: go back inside Hopday first, close the app only on the first page */
  useEffect(() => {
    if (IOS) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (canGoBack.current) { web.current?.goBack(); return true; }
      return false;
    });
    return () => sub.remove();
  }, []);

  const reply = (id: number, ok: boolean, value: unknown) => {
    web.current?.injectJavaScript(`window.__hnReply(${id}, ${ok}, ${JSON.stringify(value ?? null)}); true;`);
  };

  /* the phone's recogniser reports back to the page's SpeechRecognition */
  useEffect(() => {
    if (!SPEECH_OK) return;
    const send = (type: string, payload?: unknown) =>
      web.current?.injectJavaScript(`window.__hnSpeech && window.__hnSpeech(${JSON.stringify(type)}, ${JSON.stringify(payload ?? null)}); true;`);
    const subs = [
      ExpoSpeechRecognitionModule.addListener("start", () => send("start")),
      ExpoSpeechRecognitionModule.addListener("audiostart", () => send("audiostart")),
      ExpoSpeechRecognitionModule.addListener("speechstart", () => send("speechstart")),
      ExpoSpeechRecognitionModule.addListener("result", (ev) => { const t = (ev.results && ev.results[0] && ev.results[0].transcript) || ""; if (t) lastText = t; if (ev.isFinal) sentFinal = true; send("result", { isFinal: ev.isFinal, results: [{ transcript: t }] }); }),
      ExpoSpeechRecognitionModule.addListener("nomatch", () => send("nomatch")),
      ExpoSpeechRecognitionModule.addListener("error", (ev) => send("error", { error: ev.error, message: ev.message })),
      ExpoSpeechRecognitionModule.addListener("end", () => { if (!sentFinal && lastText) send("result", { isFinal: true, results: [{ transcript: lastText }] }); sentFinal = true; send("end"); }),
    ];
    return () => subs.forEach((x) => x.remove());
  }, []);

  const onMessage = useCallback(async (e: WebViewMessageEvent) => {
    let msg: { id: number; type: string; data: any };
    try { msg = JSON.parse(e.nativeEvent.data); } catch { return; }
    if (msg.type === "painted") { setCover(false); SplashScreen.hideAsync().catch(() => {}); return; }
    try {
      if (msg.type === "steps") reply(msg.id, true, await stepsFor(String(msg.data.date)));
      else if (msg.type === "appleSignIn") reply(msg.id, true, await appleSignIn());
      else if (msg.type === "haptic") reply(msg.id, true, await haptic(String(msg.data.kind || "tap")));
      else if (msg.type === "askReview") reply(msg.id, true, await askReview());
      else if (msg.type === "pushStatus") reply(msg.id, true, await pushStatus());
      else if (msg.type === "pushRegister") reply(msg.id, true, await pushRegister(!!msg.data.ask));
      else if (msg.type === "tripStatus") reply(msg.id, true, await tripStatus(msg.data));
      else if (msg.type === "openLink") reply(msg.id, true, await openLink(String(msg.data.url || "")));
      else if (msg.type === "bgLocStatus") reply(msg.id, true, await bgLocStatus());
      else if (msg.type === "bgLocStart") reply(msg.id, true, await bgLocStart(msg.data));
      else if (msg.type === "bgLocStop") reply(msg.id, true, await bgLocStop(msg.data));
      else if (msg.type === "bgLocTrail") reply(msg.id, true, bgLocTrail(msg.data));
      else if (msg.type === "askPermission") reply(msg.id, true, await askPermission(String(msg.data.kind || "")));
      else if (msg.type === "speechStart") reply(msg.id, true, await speechStart(msg.data));
      else if (msg.type === "speechStop") { ExpoSpeechRecognitionModule.stop(); reply(msg.id, true, true); }
      else if (msg.type === "speechAbort") { ExpoSpeechRecognitionModule.abort(); reply(msg.id, true, true); }
      else if (msg.type === "shareFile") reply(msg.id, true, await shareFile(msg.data.dataUrl, msg.data.name));
      else reply(msg.id, false, "unknown");
    } catch (err: any) {
      reply(msg.id, false, String(err?.message || err));
    }
  }, []);

  /* Google (and other) sign-in opens in Apple's secure sign-in window, then comes back into the app */
  const signIn = useCallback(async (authorizeUrl: string) => {
    const u = new URL(authorizeUrl);
    u.searchParams.set("redirect_to", AUTH_CALLBACK);
    const res = await WebBrowser.openAuthSessionAsync(u.toString(), AUTH_CALLBACK);
    if (res.type !== "success" || !res.url) {
      /* window closed without finishing: take the page back to the sign-in buttons */
      web.current?.injectJavaScript(`try{ busy(false); }catch(e){} true;`);
      return;
    }
    const back = res.url.replace(/^hopday:\/\/auth\/?/, "");
    if (back.startsWith("#")) {
      /* hand the login to the open page (changing only the #part would not reload it) */
      web.current?.injectJavaScript(`location.hash=${JSON.stringify(back)}; if(window.__hnTakeAuth) window.__hnTakeAuth(); true;`);
    } else {
      setUri(HOME + (back.startsWith("?") ? back : ""));
    }
  }, []);

  const onShouldStart = useCallback((req: ShouldStartLoadRequest) => {
    const url = req.url;
    if (url.startsWith("about:") || url.startsWith("data:") || url.startsWith("blob:")) return true;
    if (/\/auth\/v1\/authorize\?/.test(url)) { signIn(url); return false; }
    let host = "";
    try { host = new URL(url).host; } catch { /* tel:, mailto:, maps: … */ }
    if (HOSTS.includes(host)) return true;
    if (!req.isTopFrame) return true; // embedded maps, players
    if (host.endsWith(".supabase.co")) return true; // sign-in emails that land here
    openLink(url).catch(() => {});
    return false;
  }, [signIn]);

  return (
    <View style={[styles.root, IOS ? null : { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
      <StatusBar barStyle="light-content" />
      {failed ? (
        <View style={styles.center}>
          <Text style={styles.title}>No connection</Text>
          <Text style={styles.text}>Hopday needs the internet the first time it opens. Check your connection and try again.</Text>
          <Pressable style={styles.btn} onPress={() => { setFailed(false); web.current?.reload(); }}>
            <Text style={styles.btnText}>Try again</Text>
          </Pressable>
        </View>
      ) : null}
      <WebView
        ref={web as any}
        source={{ uri }}
        style={failed ? [styles.web, styles.hidden] : styles.web}
        injectedJavaScriptBeforeContentLoaded={BRIDGE}
        injectedJavaScript={BRIDGE}
        onMessage={onMessage}
        onShouldStartLoadWithRequest={onShouldStart}
        onNavigationStateChange={(s) => { canGoBack.current = s.canGoBack; }}
        geolocationEnabled
        setSupportMultipleWindows={false}
        allowFileAccess={false}
        textZoom={100}
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
        onLoadEnd={() => { setReady(true); setCover(false); SplashScreen.hideAsync().catch(() => {}); }}
        onError={(e: any) => { if (!ready || /offline|internet|-1009/i.test(e.nativeEvent.description || "")) setFailed(true); }}
        onContentProcessDidTerminate={() => web.current?.reload()}
        applicationNameForUserAgent="HopdayApp/1.0"
        limitsNavigationsToAppBoundDomains
        allowsBackForwardNavigationGestures
        allowsLinkPreview={false}
        dataDetectorTypes="none"
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        mediaCapturePermissionGrantType="grantIfSameHostElsePrompt"
        sharedCookiesEnabled
        pullToRefreshEnabled={false}
        bounces={false}
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
      />
      {failed ? null : (
        <Animated.View pointerEvents={cover ? "auto" : "none"} style={[StyleSheet.absoluteFill, styles.cover, { opacity: fade }]} accessibilityLabel="Hopday is loading">
          <Animated.Image source={require("./assets/splash-icon.png")} resizeMode="contain"
            style={{ width: 220, height: 220, opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 0.55] }), transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 0.94] }) }] }} />
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: NAVY },
  web: { flex: 1, backgroundColor: NAVY },
  hidden: { opacity: 0, position: "absolute", width: 1, height: 1 },
  cover: { alignItems: "center", justifyContent: "center", backgroundColor: NAVY },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32, backgroundColor: NAVY },
  title: { color: "#fff", fontSize: 24, fontWeight: "800", marginBottom: 10 },
  text: { color: "#C9D2E3", fontSize: 16, textAlign: "center", lineHeight: 22, marginBottom: 24 },
  btn: { backgroundColor: "#FFB020", paddingHorizontal: 28, paddingVertical: 14, borderRadius: 14 },
  btnText: { color: NAVY, fontWeight: "800", fontSize: 16 },
});
