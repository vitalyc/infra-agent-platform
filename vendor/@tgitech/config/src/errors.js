class ConfigError extends Error {
  constructor(message, info) {
    super(message);
    this.name = "ConfigError";
    this.info = info || {};
  }
}
module.exports = { ConfigError };
