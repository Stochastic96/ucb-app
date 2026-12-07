// Keeps `npx expo prebuild` output buildable from Xcode with a free (personal-team)
// Apple ID. Keep it FIRST in app.json "plugins": mods run in reverse order, so it runs last.
const { withEntitlementsPlist, withPodfile } = require('expo/config-plugins');

const MIN_IOS = '15.1'; // Expo SDK 54's own minimum
const MARKER = '# withLocalIosBuild: raise pod deployment targets';

module.exports = function withLocalIosBuild(config) {
  // 1. expo-notifications adds the Push Notifications entitlement (aps-environment).
  //    The app only schedules LOCAL reminders and never asks for a push token, and a
  //    personal team cannot sign that entitlement, so signing would fail.
  config = withEntitlementsPlist(config, (cfg) => {
    delete cfg.modResults['aps-environment'];
    return cfg;
  });

  // 2. Some pods (lottie, RNSVG, AsyncStorage resource bundles, ReachabilitySwift)
  //    declare iOS 12–13. Recent Xcode refuses anything below 15.0.
  config = withPodfile(config, (cfg) => {
    const src = cfg.modResults.contents;
    if (src.includes(MARKER)) return cfg;
    cfg.modResults.contents = src.replace(
      /post_install do \|installer\|\n/,
      (m) => `${m}    ${MARKER}
    installer.pods_project.targets.each do |t|
      t.build_configurations.each do |c|
        if c.build_settings['IPHONEOS_DEPLOYMENT_TARGET'].to_f < ${MIN_IOS}
          c.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '${MIN_IOS}'
        end
      end
    end
`
    );
    return cfg;
  });

  return config;
};
