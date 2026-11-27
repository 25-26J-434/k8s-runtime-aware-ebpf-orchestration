// Runtime configuration for the Kernel Eye UI.
// In local dev this stays empty, so the UI talks to http://<page-host>:8080 (port-forward).
// The container image overwrites this file at startup (see frontend/docker/40-kerneleye-config.sh).
window.__KERNELEYE_CONFIG__ = window.__KERNELEYE_CONFIG__ || {};
