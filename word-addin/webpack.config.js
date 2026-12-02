/* eslint-disable no-undef */

const devCerts = require("office-addin-dev-certs");
const CopyWebpackPlugin = require("copy-webpack-plugin");
const HtmlWebpackPlugin = require("html-webpack-plugin");
const webpack = require("webpack");

// Port 3001 : le port 3000 est occupé par le proxy LumenJuris (lumenjuris/proxy).
const urlDev = "https://localhost:3001/";
const urlProd = "https://app.lumenjuris.com/word-addin/"; // Emplacement public du complément (hébergé sur app.lumenjuris.com)

async function getHttpsOptions() {
  const httpsOptions = await devCerts.getHttpsServerOptions();
  return { ca: httpsOptions.ca, key: httpsOptions.key, cert: httpsOptions.cert };
}

module.exports = async (env, options) => {
  const dev = options.mode === "development";
  const config = {
    devtool: "source-map",
    entry: {
      // whatwg-fetch : les anciennes versions de Word (Office 2016/2019 sous Windows)
      // affichent le volet dans un navigateur intégré sans `fetch`.
      polyfill: ["core-js/stable", "regenerator-runtime/runtime", "whatwg-fetch"],
      react: ["react", "react-dom"],
      taskpane: {
        import: ["./src/taskpane/index.tsx", "./src/taskpane/taskpane.html"],
        dependOn: "react",
      },
      commands: "./src/commands/commands.ts",
    },
    output: {
      clean: true,
    },
    resolve: {
      extensions: [".ts", ".tsx", ".html", ".js"],
    },
    module: {
      rules: [
        {
          test: /\.ts$/,
          exclude: /node_modules/,
          use: {
            loader: "babel-loader",
          },
        },
        {
          test: /\.tsx?$/,
          exclude: /node_modules/,
          use: ["ts-loader"],
        },
        {
          test: /\.html$/,
          exclude: /node_modules/,
          use: "html-loader",
        },
        {
          test: /\.(png|jpg|jpeg|ttf|woff|woff2|gif|ico)$/,
          type: "asset/resource",
          generator: {
            filename: "assets/[name][ext][query]",
          },
        },
      ],
    },
    plugins: [
      new HtmlWebpackPlugin({
        filename: "taskpane.html",
        template: "./src/taskpane/taskpane.html",
        chunks: ["polyfill", "taskpane", "react"],
      }),
      new CopyWebpackPlugin({
        patterns: [
          {
            // Fenêtre de dialogue de connexion Google / Microsoft (page statique).
            from: "src/auth/auth-dialog.html",
            to: "auth-dialog.html",
          },
          // Lecteur de PDF de la signature (le même que la plateforme), chargé à la demande.
          { from: "node_modules/pdfjs-dist/legacy/build/pdf.min.js", to: "pdf.min.js" },
          { from: "node_modules/pdfjs-dist/legacy/build/pdf.worker.min.js", to: "pdf.worker.min.js" },
          {
            from: "assets/*",
            to: "assets/[name][ext][query]",
          },
          {
            from: "manifest*.xml",
            to: "[name]" + "[ext]",
            transform(content) {
              if (dev) {
                return content;
              } else {
                return content.toString().replace(new RegExp(urlDev, "g"), urlProd);
              }
            },
          },
        ],
      }),
      new HtmlWebpackPlugin({
        filename: "commands.html",
        template: "./src/commands/commands.html",
        chunks: ["polyfill", "commands"],
      }),
      new webpack.ProvidePlugin({
        Promise: ["es6-promise", "Promise"],
      }),
    ],
    devServer: {
      hot: true,
      headers: {
        "Access-Control-Allow-Origin": "*",
      },
      server: {
        type: "https",
        options: env.WEBPACK_BUILD || options.https !== undefined ? options.https : await getHttpsOptions(),
      },
      port: process.env.npm_package_config_dev_server_port || 3001,
      // Connexion Google / Microsoft en local : la fenêtre de dialogue Office
      // refuse toute page HTTP (erreur 12003). On fait donc passer les routes
      // OAuth du backNode (http://127.0.0.1:3020) par ce serveur HTTPS.
      proxy: [
        {
          context: ["/auth"],
          target: "http://127.0.0.1:3020",
          changeOrigin: false,
        },
      ],
    },
  };

  return config;
};
