import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = process.env.AXIS_MOBILE_PROJECT_DIR ?? fileURLToPath(new URL('..', import.meta.url));
const path = relative => resolve(root, relative);
const update = (file, transform) => { if (existsSync(file)) { const before = readFileSync(file, 'utf8'), after = transform(before); if (before !== after) writeFileSync(file, after); } };

// Plugin callbacks are harmless without an entitlement. Enable the entitlement only
// when the selected Apple signing team/profile supports Push Notifications.
update(path('ios/App/App/AppDelegate.swift'), source => {
  if (source.includes('didRegisterForRemoteNotificationsWithDeviceToken')) return source;
  const end = source.lastIndexOf('}');
  if (end < 0) throw new Error('Cannot find AppDelegate class');
  return source.slice(0, end) + `
    // Axis push registration callbacks (generated, idempotent).
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }
` + source.slice(end);
});
if (process.env.AXIS_IOS_PUSH === '1') {
  const environment = process.env.VITE_AXIS_APNS_ENVIRONMENT ?? 'development';
  if (!['development', 'production'].includes(environment)) throw new Error('Invalid APNs environment');
  const entitlement = path('ios/App/App/AxisPush.entitlements');
  if (existsSync(path('ios/App/App'))) {
    const entry = `<key>aps-environment</key><string>${environment}</string>`;
    const existing = existsSync(entitlement) ? readFileSync(entitlement, 'utf8') : `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict></dict></plist>\n`;
    const match = /<key>aps-environment<\/key>\s*<string>[^<]*<\/string>/;
    if (!/<\/dict>\s*<\/plist>/.test(existing) || existing.includes('<key>aps-environment</key>') && !match.test(existing)) throw new Error('Cannot safely update AxisPush.entitlements');
    writeFileSync(entitlement, match.test(existing) ? existing.replace(match, entry) : existing.replace(/<\/dict>(\s*<\/plist>)/, `${entry}</dict>$1`));
    update(path('ios/App/App.xcodeproj/project.pbxproj'), source => source.replace(/buildSettings = \{([\s\S]*?)\n\s*\};/g, (block, settings) => {
      if (!settings.includes('PRODUCT_BUNDLE_IDENTIFIER')) return block;
      // Do not silently discard an existing custom entitlement file.
      const old = settings.match(/CODE_SIGN_ENTITLEMENTS = ([^;]+);/);
      if (old && !old[1].includes('AxisPush.entitlements')) throw new Error('Merge aps-environment into the existing CODE_SIGN_ENTITLEMENTS file before enabling Axis push');
      return old ? block : block.replace('buildSettings = {', 'buildSettings = {\n\t\t\t\tCODE_SIGN_ENTITLEMENTS = App/AxisPush.entitlements;');
    }));
  }
}

update(path('android/app/src/main/AndroidManifest.xml'), source => {
  const permissions = ['android.permission.POST_NOTIFICATIONS', 'android.permission.SCHEDULE_EXACT_ALARM'];
  for (const permission of permissions) if (!source.includes(`android:name="${permission}"`)) source = source.replace('</manifest>', `    <uses-permission android:name="${permission}" />\n</manifest>`);
  return source;
});
