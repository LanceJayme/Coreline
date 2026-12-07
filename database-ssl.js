const fs = require("fs");
const path = require("path");

function getDatabaseSslConfig() {
  const configuredCertificate = process.env.SUPABASE_DB_CA_CERT_CONTENT;
  if (configuredCertificate) {
    const ca = configuredCertificate.replace(/\\n/g, "\n");
    if (!ca.includes("-----BEGIN CERTIFICATE-----")) {
      throw new Error("SUPABASE_DB_CA_CERT_CONTENT must contain a PEM-encoded CA certificate.");
    }
    return { rejectUnauthorized: true, ca };
  }

  const certificatePath = process.env.SUPABASE_DB_CA_CERT || ".certs/prod-ca-2021.crt";

  const resolvedPath = path.resolve(__dirname, certificatePath);
  let ca;
  try {
    ca = fs.readFileSync(resolvedPath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error(`Supabase database CA certificate not found: ${resolvedPath}`);
    }
    throw error;
  }
  if (!ca.includes("-----BEGIN CERTIFICATE-----")) {
    throw new Error("SUPABASE_DB_CA_CERT must point to a PEM-encoded CA certificate.");
  }

  return { rejectUnauthorized: true, ca };
}

function getDatabaseConnectionOptions(connectionString) {
  const url = new URL(connectionString);
  for (const parameter of ["ssl", "sslmode", "sslrootcert", "sslcert", "sslkey", "sslnegotiation"]) {
    url.searchParams.delete(parameter);
  }
  return {
    connectionString: url.toString(),
    ssl: getDatabaseSslConfig()
  };
}

module.exports = { getDatabaseConnectionOptions };
