import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { it, expect } from 'vitest';

it('configures generated native push projects idempotently and preserves existing entitlements', () => {
  const root = mkdtempSync(join(tmpdir(), 'axis-native-push-'));
  try {
    const app = join(root, 'ios/App/App'), project = join(root, 'ios/App/App.xcodeproj'), android = join(root, 'android/app/src/main');
    for (const path of [app, project, android]) mkdirSync(path, { recursive: true });
    writeFileSync(join(app, 'AppDelegate.swift'), 'class AppDelegate {\n}\n');
    writeFileSync(join(project, 'project.pbxproj'), 'buildSettings = {\n PRODUCT_BUNDLE_IDENTIFIER = app.cortex.ios;\n};');
    writeFileSync(join(android, 'AndroidManifest.xml'), '<manifest><application /></manifest>');
    const run = () => spawnSync(process.execPath, [resolve('../mobile/scripts/configure-push.mjs')], { env: { ...process.env, AXIS_MOBILE_PROJECT_DIR: root, AXIS_IOS_PUSH: '1', VITE_AXIS_APNS_ENVIRONMENT: 'development' }, encoding: 'utf8' });
    expect(run().status).toBe(0); expect(run().status).toBe(0);
    expect(readFileSync(join(app, 'AppDelegate.swift'), 'utf8').match(/func application/g)).toHaveLength(2);
    expect(readFileSync(join(project, 'project.pbxproj'), 'utf8').match(/CODE_SIGN_ENTITLEMENTS/g)).toHaveLength(1);
    expect(readFileSync(join(android, 'AndroidManifest.xml'), 'utf8').match(/SCHEDULE_EXACT_ALARM/g)).toHaveLength(1);
    const entitlements = join(app, 'AxisPush.entitlements');
    writeFileSync(entitlements, readFileSync(entitlements, 'utf8').replace('</dict>', '<key>com.apple.developer.associated-domains</key><array><string>applinks:example.com</string></array></dict>'));
    expect(run().status).toBe(0);
    expect(readFileSync(entitlements, 'utf8')).toContain('applinks:example.com');
    expect(readFileSync(entitlements, 'utf8').match(/aps-environment/g)).toHaveLength(1);
    writeFileSync(join(project, 'project.pbxproj'), 'buildSettings = {\n PRODUCT_BUNDLE_IDENTIFIER = app.cortex.ios;\n CODE_SIGN_ENTITLEMENTS = App/Custom.entitlements;\n};');
    expect(run().status).not.toBe(0);
    expect(readFileSync(join(project, 'project.pbxproj'), 'utf8')).toContain('App/Custom.entitlements');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
