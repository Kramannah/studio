
'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { 
  collection, 
  getDocs, 
  query, 
  where, 
  doc, 
  setDoc, 
  writeBatch, 
  limit
} from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from './use-auth';
import { getStartOfYearISO, safeStorageSet, parseAnyDate } from '@/lib/utils';
import { parseISO, isAfter } from 'date-fns';
import { errorEmitter } from '@/firebase/error-emitter';
import { FirestorePermissionError, type SecurityRuleContext } from '@/firebase/errors';
import type { Q4Allocation, CoverageEntry, IndividualAllocation } from '@/lib/types';

// STORAGE KEYS for persistent offline access
const ALLOCATIONS_CACHE_KEY = 'sfe-allocations-v1';
const USAGE_CACHE_KEY = 'sfe-usage-v1';
const CACHE_TTL = 30 * 60 * 1000; // 30 Minutes for fresh check

/**
 * Hook for managing inventory allocations.
 * Uses persistent localStorage to ensure dropdowns load instantly without signal.
 */
export const useQ4Allocation = (active: boolean = true, includeUsage: boolean = false, targetUserId?: string, isAdminView: boolean = false) => {
  const { user } = useAuth();
  const effectiveUserId = targetUserId || user?.uid;
  const [allocations, setAllocations] = useState<Q4Allocation[]>([]);
  const [usedQuantities, setUsedQuantities] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(active);
  const isFirstLoadRef = useRef(true);

  // 1. Initial Load from LocalStorage (Instant UI)
  useEffect(() => {
    if (!effectiveUserId) return;

    try {
      const cachedAlloc = localStorage.getItem(`${ALLOCATIONS_CACHE_KEY}_${effectiveUserId}`);
      if (cachedAlloc) {
        const parsed = JSON.parse(cachedAlloc);
        setAllocations(parsed.data || []);
      }

      if (includeUsage) {
        const cachedUsage = localStorage.getItem(`${USAGE_CACHE_KEY}_${effectiveUserId}`);
        if (cachedUsage) {
          const parsed = JSON.parse(cachedUsage);
          setUsedQuantities(parsed.data || {});
        }
      }
    } catch (e) {
      console.warn("Failed to load inventory cache:", e);
    }
  }, [effectiveUserId, includeUsage]);

  const performFetch = useCallback(async (force = false) => {
    if (!db || !active || !user) {
        if (!user && active) setLoading(false);
        return;
    }

    // Check if we already have data and don't need a refresh yet
    if (!force && !isFirstLoadRef.current) {
        const cachedAlloc = localStorage.getItem(`${ALLOCATIONS_CACHE_KEY}_${effectiveUserId}`);
        if (cachedAlloc) {
            const { timestamp } = JSON.parse(cachedAlloc);
            if (Date.now() - timestamp < CACHE_TTL) {
                setLoading(false);
                return;
            }
        }
    }

    setLoading(true);

    try {
        // A. Resolve Master Samples
        const samplesSnapshot = await getDocs(query(collection(db!, "marketingSamples"), limit(2000)))
            .catch(async (error) => {
                if (error.code === 'permission-denied') {
                  errorEmitter.emit('permission-error', new FirestorePermissionError({
                      path: 'marketingSamples',
                      operation: 'list',
                  } satisfies SecurityRuleContext));
                }
                throw error;
            });

        const masterList = samplesSnapshot.docs.map(docSnap => {
            const data = docSnap.data();
            return { 
                id: docSnap.id, 
                prodGroupProdSubGroup: (data.prodGroupProdSubGroup || data.productGroup || "Uncategorized").toString().trim(), 
                displayMaterialName: (data.displayMaterialName || data.materialName || "Unknown Item").toString().trim(), 
                allocationQuantity: Number(data.allocationQuantity || 0),
                isGlobal: data.isGlobal !== false
            } as Q4Allocation;
        });

        // B. Resolve Individual Overrides
        const overrides = new Map<string, number>();
        if (effectiveUserId) {
            const overSnap = await getDocs(query(collection(db!, "individualAllocations"), where("userId", "==", effectiveUserId)));
            overSnap.forEach(d => {
                const data = d.data() as IndividualAllocation;
                if (data.sampleId) overrides.set(data.sampleId, data.quantity);
            });
        }

        // C. Calculate Usage
        let used: Record<string, number> = {};
        if (includeUsage && effectiveUserId) {
            const startOfYear = getStartOfYearISO();
            const entriesSnap = await getDocs(query(collection(db!, "coverageEntries"), where("userId", "==", effectiveUserId), where("coverageDate", ">=", startOfYear), limit(5000)));
            
            entriesSnap.docs.forEach(d => {
                const data = d.data() as CoverageEntry;
                const process = (name?: string, qty?: number) => {
                    const key = String(name ?? "").toLowerCase().trim();
                    if (!key) return;
                    const qVal = Math.round(Number(qty || 0));
                    if (!isNaN(qVal) && qVal !== 0) used[key] = (used[key] || 0) + qVal;
                };
                process(data.primarySampleName, data.primaryProductQty);
                process(data.secondarySampleName, data.secondaryProductQty);
                data.reminderProducts?.forEach(rp => rp?.sampleName && process(rp.sampleName, rp.quantity));
            });
        }

        // D. Merge and Finalize
        let finalAllocations = masterList.map(sample => ({
            ...sample,
            allocationQuantity: overrides.has(sample.id) ? overrides.get(sample.id)! : sample.allocationQuantity,
            isOverridden: overrides.has(sample.id)
        }));

        if (!isAdminView && effectiveUserId) {
            finalAllocations = finalAllocations.filter(s => s.isGlobal !== false || s.isOverridden === true);
        }

        finalAllocations.sort((a, b) => a.displayMaterialName.toLowerCase().localeCompare(b.displayMaterialName.toLowerCase()));

        // E. Update State and Persistent Cache
        setAllocations(finalAllocations);
        setUsedQuantities(used);
        
        safeStorageSet(`${ALLOCATIONS_CACHE_KEY}_${effectiveUserId}`, JSON.stringify({ data: finalAllocations, timestamp: Date.now() }));
        if (includeUsage) {
            safeStorageSet(`${USAGE_CACHE_KEY}_${effectiveUserId}`, JSON.stringify({ data: used, timestamp: Date.now() }));
        }

        isFirstLoadRef.current = false;
    } catch (error) {
        console.error("Allocation sync error:", error);
    } finally {
        setLoading(false);
    }
  }, [effectiveUserId, active, includeUsage, isAdminView, user]);

  useEffect(() => {
    if (active && user && navigator.onLine) {
      performFetch();
    }
  }, [performFetch, active, user]);

  const refetch = useCallback(() => performFetch(true), [performFetch]);

  const saveAllocation = async (data: Omit<Q4Allocation, 'id'> & { id?: string }) => {
    if (!db) return false;
    const { id, ...rest } = data;
    const docRef = id ? doc(db!, "marketingSamples", id) : doc(collection(db!, "marketingSamples"));
    if (rest.isGlobal === undefined) rest.isGlobal = true;

    try {
        await setDoc(docRef, rest, { merge: true });
        refetch();
        return true;
    } catch (error: any) {
        if (error.code === 'permission-denied') {
            errorEmitter.emit('permission-error', new FirestorePermissionError({
                path: docRef.path,
                operation: 'write',
                requestResourceData: rest,
            } satisfies SecurityRuleContext));
        }
        return false;
    }
  };

  const saveIndividualAllocation = async (userId: string, sampleId: string, quantity: number) => {
    if (!db) return false;
    const docId = `${userId}_${sampleId}`;
    const docRef = doc(db!, "individualAllocations", docId);
    const payload = { userId, sampleId, quantity, updatedAt: new Date().toISOString() };

    try {
        await setDoc(docRef, payload, { merge: true });
        refetch();
        return true;
    } catch (error: any) {
        if (error.code === 'permission-denied') {
            errorEmitter.emit('permission-error', new FirestorePermissionError({
                path: docRef.path,
                operation: 'write',
                requestResourceData: payload,
            } satisfies SecurityRuleContext));
        }
        return false;
    }
  };

  const addAllocationsBulk = async (data: Omit<Q4Allocation, 'id'>[]) => {
    if (!db) return false;
    const batch = writeBatch(db!);
    data.forEach(item => {
        const payload = { ...item, isGlobal: item.isGlobal !== false };
        batch.set(doc(collection(db!, "marketingSamples")), payload);
    });
    
    try {
        await batch.commit();
        refetch();
        return true;
    } catch (error: any) {
        if (error.code === 'permission-denied') {
            errorEmitter.emit('permission-error', new FirestorePermissionError({
                path: 'marketingSamples',
                operation: 'write',
                requestResourceData: data,
            } satisfies SecurityRuleContext));
        }
        return false;
    }
  };

  const deleteAllocationsBulk = async (ids: string[]) => {
    if (!db) return false;
    const batch = writeBatch(db!);
    ids.forEach(id => batch.delete(doc(db!, "marketingSamples", id)));
    
    try {
        await batch.commit();
        refetch();
        return true;
    } catch (error: any) {
        if (error.code === 'permission-denied') {
            errorEmitter.emit('permission-error', new FirestorePermissionError({
                path: 'marketingSamples',
                operation: 'delete',
            } satisfies SecurityRuleContext));
        }
        return false;
    }
  };

  return { 
    allocations, 
    usedQuantities, 
    loading, 
    refetch,
    saveAllocation,
    saveIndividualAllocation,
    addAllocationsBulk,
    deleteAllocationsBulk
  };
};
