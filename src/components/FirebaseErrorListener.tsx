'use client';

import { useState, useEffect } from 'react';
import { errorEmitter } from '@/firebase/error-emitter';
import { FirestorePermissionError } from '@/firebase/errors';

/**
 * An invisible component that listens for globally emitted 'permission-error' events.
 * It provides debugging context for developers without crashing the app for users.
 */
export function FirebaseErrorListener() {
  const [error, setError] = useState<FirestorePermissionError | null>(null);

  useEffect(() => {
    const handleError = (error: FirestorePermissionError) => {
      // Log for technical investigation
      console.warn("Firestore Permission Denied:", error.request.path, error.request.method);
      
      // Only set state to trigger a potential boundary if we are in development mode
      if (process.env.NODE_ENV === 'development') {
        setError(error);
      }
    };

    errorEmitter.on('permission-error', handleError);
    return () => errorEmitter.off('permission-error', handleError);
  }, []);

  // In production, we never throw here to avoid the "Application Error" crash screen.
  // In development, we throw to help the agent identify security rule gaps.
  if (error && process.env.NODE_ENV === 'development') {
    throw error;
  }

  return null;
}
