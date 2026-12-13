import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';
import { Platform } from 'react-native';
import { api } from './api';
import type { Booking, CustomerPayment } from '../types';

interface OrderResponse {
  mode: 'razorpay' | 'test';
  gateway: 'Razorpay';
  keyId: string | null;
  orderId: string;
  amountInr: number;
  amountPaise: number;
  currency: 'INR';
  bookingId: string;
  stage: 'deposit' | 'balance';
  description: string;
  customer: { name: string; email: string; phone: string };
}

export interface OnlinePaymentResult {
  booking?: Booking;
  payment?: CustomerPayment;
  mode: 'razorpay' | 'test';
  cancelled?: boolean;
  /** Paid (or sent, in test mode) but waiting for KeyGo to verify the documents before it confirms. */
  waiting?: boolean;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void };
  }
}

let scriptPromise: Promise<void> | null = null;

function loadRazorpayScript(): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Browser window unavailable.'));
  }
  if (window.Razorpay) return Promise.resolve();
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      scriptPromise = null;
      reject(new Error('Could not load Razorpay Checkout. Check your internet connection.'));
    };
    document.head.appendChild(s);
  });
  return scriptPromise;
}

async function openWebCheckout(order: OrderResponse, methodHint?: string) {
  await loadRazorpayScript();
  const Rzp = window.Razorpay;
  if (!Rzp) throw new Error('Razorpay Checkout is not available.');

  return new Promise<{ paymentId: string; signature: string } | null>((resolve, reject) => {
    let settled = false;
    const options: Record<string, unknown> = {
      key: order.keyId,
      amount: order.amountPaise,
      currency: order.currency,
      name: 'KeyGo Car Rentals',
      description: order.description,
      order_id: order.orderId,
      prefill: {
        name: order.customer.name,
        email: order.customer.email,
        contact: order.customer.phone,
        ...(methodHint ? { method: methodHint.toLowerCase().includes('card') ? 'card' : methodHint.toLowerCase().includes('net') ? 'netbanking' : methodHint.toLowerCase().includes('wallet') ? 'wallet' : 'upi' } : {}),
      },
      theme: { color: '#0C3B2E' },
      handler: (res: { razorpay_payment_id?: string; razorpay_signature?: string }) => {
        if (settled) return;
        settled = true;
        if (!res.razorpay_payment_id || !res.razorpay_signature) {
          reject(new Error('Incomplete payment response from Razorpay.'));
          return;
        }
        resolve({ paymentId: res.razorpay_payment_id, signature: res.razorpay_signature });
      },
      modal: {
        ondismiss: () => {
          if (settled) return;
          settled = true;
          resolve(null);
        },
      },
    };
    new Rzp(options).open();
  });
}

/**
 * Starts and verifies an online Razorpay payment for a booking (or completes Test Mode when keys are not configured).
 * Works across Web (Razorpay Checkout popup) and Android/iOS (Expo WebBrowser hosted checkout).
 */
export async function startOnlinePayment(bookingId: string, methodHint?: string): Promise<OnlinePaymentResult> {
  const enc = encodeURIComponent(bookingId);
  if (Platform.OS === 'web') {
    const order = await api<OrderResponse>(`/me/bookings/${enc}/payment/order`, {
      method: 'POST',
      body: { method: methodHint },
    });

    if (order.mode === 'test') {
      const done = await api<{ booking: Booking; payment: CustomerPayment; waiting?: boolean }>(`/me/bookings/${enc}/payment/verify`, {
        method: 'POST',
        body: { orderId: order.orderId, method: methodHint },
      });
      return { mode: 'test', booking: done.booking, payment: done.payment, waiting: done.waiting };
    }

    const rzp = await openWebCheckout(order, methodHint);
    if (!rzp) return { mode: 'razorpay', cancelled: true };

    const done = await api<{ booking: Booking; payment: CustomerPayment; waiting?: boolean }>(`/me/bookings/${enc}/payment/verify`, {
      method: 'POST',
      body: {
        orderId: order.orderId,
        razorpayPaymentId: rzp.paymentId,
        razorpaySignature: rzp.signature,
        method: methodHint,
      },
    });
    return { mode: 'razorpay', booking: done.booking, payment: done.payment, waiting: done.waiting };
  }

  // Native Android/iOS: hosted Razorpay Checkout inside Expo WebBrowser
  const returnUrl = Linking.createURL('payment-result');
  const session = await api<{ checkoutUrl: string; orderId: string; mode: 'razorpay' | 'test' }>(`/me/bookings/${enc}/payment/checkout-url`, {
    method: 'POST',
    body: { returnUrl, method: methodHint },
  });
  const authResult = await WebBrowser.openAuthSessionAsync(session.checkoutUrl, returnUrl);
  if (authResult.type !== 'success' || !authResult.url) {
    return { mode: session.mode, cancelled: true };
  }
  const parsed = Linking.parse(authResult.url);
  if (parsed.queryParams?.status !== 'success') {
    return { mode: session.mode, cancelled: true };
  }
  return { mode: session.mode };
}
