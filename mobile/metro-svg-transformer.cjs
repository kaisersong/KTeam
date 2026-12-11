const {createRequire} = require('node:module');
const expoRequire = createRequire(require.resolve('expo/package.json'));
const expoTransformer = expoRequire('@expo/metro-config/babel-transformer');

exports.transform = ({src, filename, ...options}) => expoTransformer.transform({
  ...options,
  filename,
  src: filename.endsWith('.svg') ? `module.exports = ${JSON.stringify(src)};` : src,
});
