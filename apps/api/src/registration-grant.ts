interface UserLookup {
  getUser(userId: string): Promise<{ email?: string }>;
}

export function createInitialGrantEligibility(auth: UserLookup) {
  return async (userId: string): Promise<boolean> => {
    const { email } = await auth.getUser(userId);
    return typeof email === 'string' && /^[^@+]+@[^@]+$/.test(email);
  };
}
