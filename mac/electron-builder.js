// Packs MyNote.app into a .dmg (first install) and a .zip (what the app downloads to update itself).
const { googleClientId } = require('./config.json');
// Google sends the sign-in result back to the app through this address (the client ID written backwards)
const scheme = googleClientId ? googleClientId.split('.').reverse().join('.') : 'com.mynote.mac';

module.exports = {
  appId: 'com.mynote.mac',
  productName: 'MyNote',
  files: ['main.js', 'preload.js', 'auth.js', 'updater.js', 'config.json', 'package.json'],
  directories: { output: 'dist', buildResources: 'build' },
  artifactName: '${env.MAC_NAME}.${ext}',
  protocols: [{ name: 'MyNote Google sign-in', schemes: [scheme] }],
  electronLanguages: ['en', 'vi'],
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    onlyLoadAppFromAsar: true,
    enableEmbeddedAsarIntegrityValidation: true,
  },
  mac: {
    category: 'public.app-category.productivity',
    target: ['dmg', 'zip'],
    icon: 'build/icon.png',
    identity: '-', // no paid Apple Developer account: signed "ad hoc", so macOS asks once before the first opening
    hardenedRuntime: false,
    notarize: false,
    extendInfo: {
      // syncing with the tablet over the same Wi-Fi (macOS 15 and later asks the person once)
      NSLocalNetworkUsageDescription: 'MyNote kết nối trực tiếp với tablet của ông trong cùng Wi-Fi để đồng bộ ghi chú.',
    },
  },
  dmg: {
    title: 'MyNote',
    contents: [
      { x: 150, y: 190, type: 'file' },
      { x: 390, y: 190, type: 'link', path: '/Applications' },
    ],
  },
};
