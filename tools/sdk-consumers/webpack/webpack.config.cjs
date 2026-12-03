// Plain webpack 5 — no special config for the SDK: its `new URL(..., import.meta.url)`
// assets (WASM, fonts) and `new Worker(new URL(...))` workers are handled by
// webpack's built-in asset modules and worker support.
const path = require('node:path');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');

module.exports = {
  entry: './src/index.jsx',
  output: { path: path.resolve(__dirname, 'dist'), filename: '[name].[contenthash].js', clean: true },
  resolve: { extensions: ['.js', '.jsx'] },
  module: {
    rules: [
      { test: /\.jsx?$/, exclude: /node_modules/, loader: 'esbuild-loader', options: { jsx: 'automatic', target: 'es2022' } },
      { test: /\.css$/, use: [MiniCssExtractPlugin.loader, 'css-loader'] },
    ],
  },
  plugins: [new HtmlWebpackPlugin({ title: 'SDK consumer: webpack 5' }), new MiniCssExtractPlugin()],
  performance: { hints: false },
};
