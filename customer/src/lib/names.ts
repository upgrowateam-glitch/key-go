import type { Customer } from '../types';

/** The name to call a customer by: their nickname if they set one in Profile, otherwise their first name. */
export function callName(c?: Pick<Customer, 'firstName' | 'nickname'> | null): string {
  return c?.nickname?.trim() || c?.firstName?.trim() || '';
}
