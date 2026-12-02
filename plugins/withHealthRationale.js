// When someone taps "privacy policy" in Android's Health Connect permission screen, Android opens this app with a special
// action. Turn that into a normal link to the privacy policy's health section, so the app shows it (App.tsx reads the link).
const { withMainActivity } = require("@expo/config-plugins");
const MARK = "/* hopday: health connect rationale */";
module.exports = function withHealthRationale(config) {
  return withMainActivity(config, (c) => {
    let src = c.modResults.contents;
    if (src.includes(MARK)) return c;
    const code = `
    ${MARK}
    if (intent?.action == "androidx.health.ACTION_SHOW_PERMISSIONS_RATIONALE" || intent?.action == "android.intent.action.VIEW_PERMISSION_USAGE") {
      intent = android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse("https://hopday.app/privacy#health"))
    }`;
    const re = /override fun onCreate\(savedInstanceState: Bundle\?\) \{/;
    if (!re.test(src)) throw new Error("withHealthRationale: onCreate not found in MainActivity");
    c.modResults.contents = src.replace(re, (m) => m + code);
    return c;
  });
};
