export function isGatewayKeyDatabaseUnavailable(message: string): boolean {
  return /(?:cannot|can't|unable to|failed to)\s+(?:reach|connect to|access)\s+(?:its\s+)?key database/i.test(
    message
  );
}

export function shouldRetryXplGatewayRequest(status: number, message: string): boolean {
  return (
    isGatewayKeyDatabaseUnavailable(message) ||
    status === 429 ||
    status >= 500
  );
}

export function formatXplGatewayError(message: string): string {
  if (isGatewayKeyDatabaseUnavailable(message)) {
    const rejectionStatus = /key has not been rejected/i.test(message)
      ? 'Your key has not been rejected; '
      : 'This does not confirm whether your key is valid; ';
    return `The AI gateway cannot currently reach its key database. ${rejectionStatus}please retry shortly.`;
  }
  return message;
}
