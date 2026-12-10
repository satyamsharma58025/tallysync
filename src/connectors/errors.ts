export type ConnectorErrorAction =
  | "reconnect"
  | "edit_mapping"
  | "edit_connection"
  | "retry"
  | "none";

export interface ConnectorErrorPresentation {
  code: string;
  title: string;
  cause: string;
  fix: string;
  action: ConnectorErrorAction;
}

export class ConnectorError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "ConnectorError";
  }
}

const knownErrors: Record<string, Omit<ConnectorErrorPresentation, "code">> = {
  AUTHENTICATION_FAILED: {
    title: "Reconnect this account",
    cause: "The destination rejected the saved credentials.",
    fix: "Reconnect the account and confirm it has permission to deliver this data.",
    action: "reconnect",
  },
  AUTHORIZATION_FAILED: {
    title: "Destination access was denied",
    cause: "The connected account does not have permission for this operation.",
    fix: "Reconnect with an account that has the required destination permissions.",
    action: "reconnect",
  },
  INVALID_CREDENTIALS: {
    title: "Credentials need attention",
    cause: "The destination rejected the configured credentials.",
    fix: "Update the connection credentials and test the connection again.",
    action: "reconnect",
  },
  TOKEN_EXPIRED: {
    title: "Reconnect this account",
    cause: "The destination authorization token has expired.",
    fix: "Reconnect the account to refresh its authorization.",
    action: "reconnect",
  },
  INVALID_MAPPING: {
    title: "Review the field mapping",
    cause: "A mapped field does not match the destination's expected structure.",
    fix: "Edit the mapping and validate required fields and data types.",
    action: "edit_mapping",
  },
  REQUIRED_FIELD_MISSING: {
    title: "A required destination field is missing",
    cause: "The outgoing data does not contain a required destination field.",
    fix: "Map a source field or provide a default value, then retry.",
    action: "edit_mapping",
  },
  TYPE_MISMATCH: {
    title: "A mapped value has the wrong type",
    cause: "The destination field expects a different data type.",
    fix: "Update the mapping transform so its output matches the destination type.",
    action: "edit_mapping",
  },
  RATE_LIMITED: {
    title: "The destination is rate-limiting requests",
    cause: "The destination asked the connector to slow down.",
    fix: "The delivery will retry automatically; lower the connection rate if this persists.",
    action: "retry",
  },
  NETWORK_TIMEOUT: {
    title: "The destination did not respond in time",
    cause: "The connection timed out before the destination responded.",
    fix: "Check destination availability; the delivery will retry automatically.",
    action: "retry",
  },
  NETWORK_ERROR: {
    title: "The destination could not be reached",
    cause: "A network error interrupted the delivery attempt.",
    fix: "Check the destination endpoint and network availability, then retry.",
    action: "retry",
  },
  SERVICE_UNAVAILABLE: {
    title: "The destination is temporarily unavailable",
    cause: "The destination returned a temporary service failure.",
    fix: "Wait for the destination to recover; the delivery will retry automatically.",
    action: "retry",
  },
  HTTP_4XX: {
    title: "The destination rejected the request",
    cause: "The destination returned a client error for the outgoing request.",
    fix: "Check the destination URL, credentials, headers, and request mapping.",
    action: "edit_connection",
  },
  HTTP_5XX: {
    title: "The destination reported a server error",
    cause: "The destination returned a server-side failure.",
    fix: "Check destination health; the delivery will retry automatically.",
    action: "retry",
  },
  DESTINATION_REJECTED: {
    title: "The destination rejected this delivery",
    cause: "The destination reported that this request cannot be processed.",
    fix: "Review the destination response and correct the connection or mapping before retrying.",
    action: "edit_connection",
  },
  SSRF_BLOCKED: {
    title: "The destination URL is not allowed",
    cause: "The URL resolves to a private, local, or otherwise restricted network address.",
    fix: "Use a public HTTPS destination endpoint that your organization controls.",
    action: "edit_connection",
  },
  RESPONSE_TOO_LARGE: {
    title: "The destination response was too large",
    cause: "The response exceeded the connector's safety limit.",
    fix: "Configure the destination to return a smaller response body.",
    action: "edit_connection",
  },
  CIRCUIT_OPEN: {
    title: "Deliveries are paused for this connection",
    cause: "Repeated destination failures opened the connection circuit breaker.",
    fix: "Check the destination and connection settings; retry after the pause ends.",
    action: "edit_connection",
  },
};

export function getConnectorErrorPresentation(
  code: string | null | undefined,
): ConnectorErrorPresentation {
  const normalizedCode = code && /^[A-Z0-9_]{1,120}$/.test(code) ? code : "UNKNOWN";
  const presentation = Object.hasOwn(knownErrors, normalizedCode)
    ? knownErrors[normalizedCode]
    : undefined;
  if (presentation) return { code: normalizedCode, ...presentation };
  return {
    code: normalizedCode,
    title: "Delivery could not be completed",
    cause: "The connector returned an error that could not be classified.",
    fix: "Review the delivery attempt details or contact your administrator.",
    action: "none",
  };
}

export function getConnectorErrorCode(error: unknown) {
  if (error instanceof ConnectorError) return error.code;
  if (error instanceof Error && /^[A-Z][A-Za-z0-9]{0,119}$/.test(error.name)) {
    const namedCode = error.name.replace(/([a-z])([A-Z])/g, "$1_$2").toUpperCase();
    return Object.hasOwn(knownErrors, namedCode) ? namedCode : "UNKNOWN";
  }
  return "UNKNOWN";
}
