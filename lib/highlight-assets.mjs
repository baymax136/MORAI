// Serve the same optional grammars in the desktop, relay and Android builds.
export const highlightAssets = [
  'powershell', 'dockerfile', 'dos', 'dart', 'gradle', 'latex', 'properties', 'protobuf', 'scala'
].map(language => [
  '/vendor/highlight-' + language + '.js',
  './node_modules/@highlightjs/cdn-assets/es/languages/' + language + '.min.js'
]);
