
import type {
  ErrorRequestHandler,
  RequestHandler,
} from "express";

const MALFORMED_JSON_MESSAGE = "Malformed JSON in request body.";

// body-parser (behind express.json) tags a request body that is not valid
// JSON with `type: "entity.parse.failed"` and status 400. Matching on that
// documented type is reliable; an unrelated SyntaxError thrown by application
// code has no such type and still ends up as a generic 500.
function isMalformedJsonError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { type?: unknown }).type === "entity.parse.failed"
  );
}

export const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json({
    success: false,
    message: `Route ${req.method} ${req.originalUrl} not found.`,
  });
};

export const errorHandler: ErrorRequestHandler = (
  err,
  _req,
  res,
  _next,
) => {
  if (isMalformedJsonError(err)) {
    // The parser's message quotes a fragment of the submitted body and the
    // error object carries the whole raw body (possibly a password), so
    // neither is returned or logged. The client gets one fixed message.
    res.status(400).json({ success: false, message: MALFORMED_JSON_MESSAGE });
    return;
  }

  console.error(err);

  const statusCode =
    typeof err.status === "number" &&
    err.status >= 400 &&
    err.status < 600
      ? err.status
      : 500;

  res.status(statusCode).json({
    success: false,
    message:
      statusCode === 500
        ? "Internal server error."
        : err.message,
  });
};
