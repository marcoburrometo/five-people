import {
  CreditFinalizeRequestSchema,
  CreditHoldRequestSchema,
  type CreditOperationResult,
  CreditReservationIdSchema,
} from '@five-people/contracts';
import {
  CreditLedgerError,
  type FirestoreCreditLedger,
} from '@five-people/database';

interface ApiRequest {
  method?: string;
  originalUrl?: string;
  headers: { authorization?: string | string[] };
  body?: unknown;
}

interface ApiResponse {
  status(code: number): ApiResponse;
  json(value: unknown): unknown;
}

export interface TokenVerifier {
  verifyIdToken(
    token: string,
    checkRevoked?: boolean,
  ): Promise<{ uid: string; root?: unknown; admin?: unknown }>;
}

type CreditLedger = Pick<
  FirestoreCreditLedger,
  'getOrCreateAccount' | 'hold' | 'release' | 'capture'
>;

function errorResponse(
  response: ApiResponse,
  status: number,
  message: string,
): unknown {
  return response.status(status).json({ error: message });
}

export function createAccountApi(
  auth: TokenVerifier,
  ledger: CreditLedger,
  rootEnabled = false,
  adminEnabled = false,
) {
  return async (
    request: ApiRequest,
    response: ApiResponse,
    next: () => void,
  ): Promise<unknown> => {
    let pathname: string;
    try {
      pathname = new URL(request.originalUrl ?? '/', 'http://localhost')
        .pathname;
    } catch {
      return errorResponse(response, 400, 'Invalid request path');
    }

    const holdRoute = pathname === '/api/credits/holds';
    const finalizeRoute =
      /^\/api\/credits\/holds\/([^/]+)\/(release|capture)$/.exec(pathname);
    if (!holdRoute && !finalizeRoute && pathname !== '/api/account') {
      next();
      return;
    }

    const method = request.method?.toUpperCase();
    if (
      (pathname === '/api/account' && method !== 'GET') ||
      ((holdRoute || finalizeRoute) && method !== 'POST')
    ) {
      return errorResponse(response, 405, 'Method not allowed');
    }
    if (adminEnabled && pathname !== '/api/account')
      return errorResponse(
        response,
        403,
        'Direct credit mutations are unavailable',
      );

    const authorization = request.headers.authorization;
    const match =
      typeof authorization === 'string'
        ? /^Bearer ([^\s]+)$/.exec(authorization)
        : undefined;
    if (!match) {
      return errorResponse(response, 401, 'Authentication required');
    }

    let identity: Awaited<ReturnType<TokenVerifier['verifyIdToken']>>;
    try {
      identity = await auth.verifyIdToken(match[1] ?? '', true);
    } catch {
      return errorResponse(response, 401, 'Invalid authentication token');
    }

    try {
      if (pathname === '/api/account') {
        return response.json({
          balance: await ledger.getOrCreateAccount(identity.uid),
          isRoot: rootEnabled && identity.root === true,
          ...(adminEnabled ? { isAdmin: identity.admin === true } : {}),
        });
      }

      const userId = identity.uid;
      let result: CreditOperationResult;
      if (holdRoute) {
        const command = CreditHoldRequestSchema.safeParse(request.body);
        if (!command.success) {
          return errorResponse(response, 400, 'Invalid request');
        }
        await ledger.getOrCreateAccount(userId);
        result = await ledger.hold(userId, command.data);
      } else if (finalizeRoute) {
        let decodedReservationId: string;
        try {
          decodedReservationId = decodeURIComponent(finalizeRoute[1] ?? '');
        } catch {
          return errorResponse(response, 400, 'Invalid reservation ID');
        }
        const reservationId =
          CreditReservationIdSchema.safeParse(decodedReservationId);
        if (!reservationId.success) {
          return errorResponse(response, 400, 'Invalid reservation ID');
        }
        const command = CreditFinalizeRequestSchema.safeParse(request.body);
        if (!command.success) {
          return errorResponse(response, 400, 'Invalid request');
        }
        await ledger.getOrCreateAccount(userId);
        result =
          finalizeRoute[2] === 'release'
            ? await ledger.release(userId, reservationId.data, command.data)
            : await ledger.capture(userId, reservationId.data, command.data);
      } else {
        return errorResponse(response, 404, 'Not found');
      }
      return response.json(result);
    } catch (error) {
      if (error instanceof CreditLedgerError) {
        const status =
          error.code === 'reservation-not-found'
            ? 404
            : error.code === 'insufficient-credits' ||
                error.code === 'reservation-exists' ||
                error.code === 'reservation-not-active' ||
                error.code === 'idempotency-conflict'
              ? 409
              : 400;
        return errorResponse(response, status, error.message);
      }
      console.error('Account request failed:', error);
      return errorResponse(response, 500, 'Account service unavailable');
    }
  };
}
