'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import type { MarketingEvent } from '@/lib/types';
import { useToast } from "@/hooks/use-toast";
import { db } from '@/lib/firebase';
import { collection, addDoc, getDocs, query, where, doc, deleteDoc, updateDoc, limit, orderBy, writeBatch } from 'firebase/firestore';
import { useAuth } from './use-auth';
import { errorEmitter } from '@/firebase/error-emitter';
import { FirestorePermissionError } from '@/firebase/errors';
import { parseISO, format, startOfMonth, endOfMonth, subMonths } from 'date-fns';

const EVENTS_CACHE_TTL = 10 * 60 * 1000; // 10 Minutes

/**
 * Sanitizes an object by removing undefined values.
 */
const sanitizeData = (data: any) => {
  return Object.fromEntries(
    Object.entries(data).filter(([_, v]) => v !== undefined)
  );
};

/**
 * Hook for managing Marketing Events (RTDs, Presentations).
 * Supports both individual PMR view and Global Admin oversight.
 */
export const useMarketingEvents = (active: boolean = true, selectedMonth?: string, userId?: string, isAdmin: boolean = false) => {
  const { toast } = useToast();
  const { user } = useAuth();
  
  const effectiveUserId = userId || user?.uid;
  
  const [events, setEvents] = useState<MarketingEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const lastFetchRef = useRef<number>(0);
  const lastQueryKeyRef = useRef<string>("");

  const fetchEvents = useCallback(async (force = false) => {
    if (!db || (!active && !force) || !navigator.onLine) return;
    
    if (!isAdmin && !effectiveUserId) return;

    const queryKey = `${effectiveUserId || 'global'}_${selectedMonth || 'default'}_${isAdmin}`;
    const now = Date.now();
    
    if (!force && lastQueryKeyRef.current === queryKey && (now - lastFetchRef.current < EVENTS_CACHE_TTL) && events.length > 0) return;

    setLoading(true);
    try {
      const refDate = selectedMonth ? parseISO(selectedMonth + "-01") : new Date();
      // If a month is selected, we fetch strictly for that month. 
      // If not, we fetch current + previous for dashboard context.
      const start = selectedMonth ? startOfMonth(refDate).toISOString() : startOfMonth(subMonths(refDate, 1)).toISOString();
      const end = endOfMonth(refDate).toISOString();

      let q;
      if (isAdmin && !userId) {
        q = query(
          collection(db, "marketingEvents"),
          where("eventDate", ">=", start),
          where("eventDate", "<=", end),
          orderBy("eventDate", "desc"),
          limit(3000)
        );
      } else {
        q = query(
          collection(db, "marketingEvents"),
          where("userId", "==", effectiveUserId),
          where("eventDate", ">=", start),
          where("eventDate", "<=", end),
          orderBy("eventDate", "desc"),
          limit(1000)
        );
      }

      const snap = await getDocs(q);
      const data = snap.docs.map(d => ({ id: d.id, ...d.data() } as MarketingEvent));
      setEvents(data);
      lastFetchRef.current = now;
      lastQueryKeyRef.current = queryKey;
    } catch (error: any) {
      console.error("Fetch marketing events failed:", error);
    } finally {
      setLoading(false);
    }
  }, [effectiveUserId, active, selectedMonth, events.length, isAdmin, userId]);

  useEffect(() => {
    if (active && (effectiveUserId || isAdmin)) fetchEvents();
  }, [fetchEvents, active, effectiveUserId, isAdmin]);

  const addEvent = async (eventData: Omit<MarketingEvent, 'id' | 'userId'>) => {
    const targetUserId = effectiveUserId || user?.uid;
    if (!targetUserId || !db) return;
    
    const { proofPhoto, ...rest } = eventData;
    const eventPayload = { ...rest, userId: targetUserId };
    const sanitized = sanitizeData(eventPayload);

    try {
        const batch = writeBatch(db);
        const mainDocRef = doc(collection(db, "marketingEvents"));
        batch.set(mainDocRef, sanitized);

        if (proofPhoto) {
            const proofDocRef = doc(db, "marketingEvents", mainDocRef.id, "proofs", "data");
            batch.set(proofDocRef, { proofPhoto, userId: targetUserId });
        }

        await batch.commit();
        setEvents(prev => [{ id: mainDocRef.id, ...sanitized, proofPhoto } as MarketingEvent, ...prev]);
        toast({ title: "Event Logged" });
        return mainDocRef.id;
    } catch (error: any) {
        errorEmitter.emit('permission-error', new FirestorePermissionError({
          path: 'marketingEvents',
          operation: 'create',
          requestResourceData: sanitized,
        }));
    }
  };

  const updateEvent = async (event: MarketingEvent) => {
    if (!db) return;
    const { id, proofPhoto, ...data } = event;
    const targetUserId = data.userId || user?.uid;
    const docRef = doc(db, "marketingEvents", id);
    const sanitized = sanitizeData(data);

    try {
        const batch = writeBatch(db);
        batch.update(docRef, sanitized);

        if (proofPhoto) {
            const proofDocRef = doc(db, "marketingEvents", id, "proofs", "data");
            batch.set(proofDocRef, { proofPhoto, userId: targetUserId }, { merge: true });
        }

        await batch.commit();
        setEvents(prev => prev.map(e => e.id === id ? { ...e, ...sanitized, proofPhoto } : e));
        toast({ title: "Event Updated" });
    } catch (error: any) {
        errorEmitter.emit('permission-error', new FirestorePermissionError({
          path: docRef.path,
          operation: 'update',
          requestResourceData: sanitized,
        }));
    }
  };

  const deleteEvent = async (id: string) => {
    if (!db) return;
    const docRef = doc(db, "marketingEvents", id);
    const proofDocRef = doc(db, "marketingEvents", id, "proofs", "data");
    
    try {
        const batch = writeBatch(db);
        batch.delete(docRef);
        batch.delete(proofDocRef);
        await batch.commit();
        setEvents(prev => prev.filter(e => e.id !== id));
        toast({ title: "Event Removed" });
    } catch (error: any) {
        errorEmitter.emit('permission-error', new FirestorePermissionError({
          path: docRef.path,
          operation: 'delete',
        }));
    }
  };

  return { events, loading, fetchEvents, addEvent, updateEvent, deleteEvent };
};
