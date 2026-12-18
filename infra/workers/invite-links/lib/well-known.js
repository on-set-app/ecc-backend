// Universal Links (iOS) and App Links (Android) for https://on-set.app/i/* (invites) and
// https://on-set.app/reset-password?token=… (password reset, docs/referral/LINKS.md).
// Both files must be served as application/json, at these exact paths, with no redirect.
// Apple matches the path only (any query string is accepted), so "/reset-password" covers the
// reset link. assetlinks.json is domain-wide; the Android app's intent filter picks the paths.

const LINK_PATHS = ["/i/*", "/reset-password"];
const SHA256_FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

// https://developer.apple.com/documentation/xcode/supporting-associated-domains
export function appleAppSiteAssociation(env) {
  const teamId = (env.APPLE_TEAM_ID || "").trim();
  const bundleId = (env.IOS_BUNDLE_ID || "").trim();
  if (!teamId || !bundleId) return { applinks: { details: [] } };
  const appId = `${teamId}.${bundleId}`;
  return {
    applinks: {
      details: [
        {
          appIDs: [appId], // iOS 13+
          components: LINK_PATHS.map((path) => ({ "/": path })),
          appID: appId, // iOS 12 and earlier
          paths: LINK_PATHS,
        },
      ],
    },
  };
}

// https://developer.android.com/training/app-links/verify-android-applinks
export function assetLinks(env) {
  const packageName = (env.ANDROID_PACKAGE || "").trim();
  const fingerprints = String(env.ANDROID_CERT_SHA256 || "")
    .split(",")
    .map((f) => f.trim().toUpperCase())
    .filter((f) => SHA256_FINGERPRINT.test(f));
  if (!packageName || fingerprints.length === 0) return [];
  return [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: packageName,
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ];
}
