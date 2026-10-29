"use client"

import { useState, useRef, useMemo, useEffect, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Progress } from "@/components/ui/progress";
import { 
    PackagePlus, 
    FileDown, 
    Download, 
    Search, 
    Loader2, 
    RefreshCw,
    Trash2,
    ChevronLeft,
    ChevronRight,
    Package,
    Plus,
    Edit,
    Globe,
    FileSpreadsheet,
    FileUp,
    User,
    Info,
    ShieldAlert
} from "lucide-react";
import { useQ4Allocation } from "@/hooks/use-q4-allocation";
import { useToast } from "@/hooks/use-toast";
import * as XLSX from 'xlsx';
import type { Q4Allocation, MarketingSample, CoverageEntry, IndividualAllocation } from "@/lib/types";
import { cn, getStartOfQuarterISO, parseAnyDate } from "@/lib/utils";
import { Checkbox } from "@/components/ui/checkbox";
import { MarketingSampleDialog } from "./marketing-sample-dialog";
import { format, parseISO, isAfter } from "date-fns";
import { useUserProfiles } from "@/hooks/use-user-profiles";
import { collection, getDocs, query, where, limit, orderBy, startAfter, deleteDoc, doc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

interface Q4AllocationViewProps {
    readOnly?: boolean;
    userId?: string;
}

export function Q4AllocationView({ readOnly = false, userId }: Q4AllocationViewProps) {
    const { allocations, usedQuantities, loading: dataLoading, refetch, addAllocationsBulk, deleteAllocationsBulk } = useQ4Allocation(true, true, userId, !readOnly);
    const { profiles, loading: profilesLoading } = useUserProfiles();
    const { toast } = useToast();
    
    const [search, setSearch] = useState('');
    const [isUploading, setIsUploading] = useState(false);
    const [isExportingAll, setIsExportingAll] = useState(false);
    const [exportProgress, setExportProgress] = useState(0);
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const [currentPage, setCurrentPage] = useState(1);
    const [mounted, setMounted] = useState(false);
    const [activeTab, setActiveTab] = useState("global");
    
    const [allOverrides, setAllOverrides] = useState<IndividualAllocation[]>([]);
    const [loadingOverrides, setLoadingOverrides] = useState(false);

    const itemsPerPage = 15;
    
    const [isDialogOpen, setIsDialogOpen] = useState(false);
    const [editingSample, setEditingSample] = useState<MarketingSample | undefined>(undefined);

    const fileInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        setMounted(true);
    }, []);

    const fetchAllOverrides = useCallback(async () => {
        if (!db || readOnly) return;
        setLoadingOverrides(true);
        try {
            const snap = await getDocs(query(collection(db, "individualAllocations"), limit(5000)));
            const data = snap.docs.map(d => ({ id: d.id, ...d.data() } as IndividualAllocation));
            setAllOverrides(data);
        } catch (e) {
            console.error("Failed to fetch overrides:", e);
        } finally {
            setLoadingOverrides(false);
        }
    }, [readOnly]);

    useEffect(() => {
        if (mounted && activeTab === "specific" && !readOnly) {
            fetchAllOverrides();
        }
    }, [activeTab, mounted, readOnly, fetchAllOverrides]);

    const handleDeleteOverride = async (id: string) => {
        if (!db) return;
        try {
            await deleteDoc(doc(db, "individualAllocations", id));
            setAllOverrides(prev => prev.filter(o => o.id !== id));
            toast({ title: "Override Removed", description: "PMR has been reverted to Global Template for this item." });
        } catch (e) {
            toast({ variant: "destructive", title: "Error", description: "Could not remove specific assignment." });
        }
    };

    const handleDeleteBulk = async () => {
        if (selectedIds.length === 0) return;
        const success = await deleteAllocationsBulk(selectedIds);
        if (success) {
            setSelectedIds([]);
            toast({ title: "Items Deleted", description: "Successfully removed selected materials from global template." });
        }
    };

    const filteredSamples = useMemo(() => {
        if (!mounted || !allocations) return [];
        const q = (search ?? "").toString().toLowerCase().trim();
        
        return allocations.filter(s => {
            if (!s) return false;
            if (readOnly) {
                if (s.isGlobal === false && !s.isOverridden) return false;
            } 
            else if (activeTab === 'global' && s.isGlobal === false) {
                return false;
            }

            const name = (s.displayMaterialName ?? s.materialName ?? "").toString().toLowerCase();
            const group = (s.prodGroupProdSubGroup ?? s.productGroup ?? "").toString().toLowerCase();
            return name.includes(q) || group.includes(q);
        });
    }, [allocations, search, mounted, readOnly, activeTab]);

    const filteredOverrides = useMemo(() => {
        const q = (search ?? "").toLowerCase().trim();
        if (!q) return allOverrides;

        return allOverrides.filter(o => {
            const pmr = profiles[o.userId];
            const pmrName = pmr ? `${pmr.firstName} ${pmr.lastName}`.toLowerCase() : "";
            const pmrCode = (pmr?.code || "").toLowerCase();
            
            const sample = allocations.find(a => a.id === o.sampleId);
            const materialName = (sample?.displayMaterialName || "").toLowerCase();
            
            return pmrName.includes(q) || pmrCode.includes(q) || materialName.includes(q);
        });
    }, [allOverrides, search, profiles, allocations]);

    const totalPages = Math.max(1, Math.ceil(filteredSamples.length / itemsPerPage));
    const paginatedSamples = useMemo(() => {
        const start = (currentPage - 1) * itemsPerPage;
        return filteredSamples.slice(start, start + itemsPerPage);
    }, [filteredSamples, currentPage]);

    useEffect(() => {
        setCurrentPage(1);
        setSelectedIds([]);
    }, [search, activeTab]);

    const handleDownloadTemplate = () => {
        const headers = ['ProdGroupProdSubGroup', 'DisplayMaterialName', 'AllocationQuantity'];
        const sampleData = [{ 'ProdGroupProdSubGroup': 'Category', 'DisplayMaterialName': 'Sample Item', 'AllocationQuantity': 100 }];
        const worksheet = XLSX.utils.json_to_sheet(sampleData, { header: headers });
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, "Template");
        XLSX.writeFile(workbook, `Marketing_Samples_Template.xlsx`);
    };

    const handleExportExcel = () => {
        const pmr = userId ? profiles[userId] : null;
        const pmrName = pmr ? `${pmr.lastName}, ${pmr.firstName}` : null;
        const pmrCode = pmr?.code || null;

        const dataToExport = filteredSamples.map(sample => {
            const name = (sample.displayMaterialName ?? sample.materialName ?? "Unknown Item").toString().trim();
            const used = usedQuantities[name.toLowerCase()] || 0;
            const allocated = sample.allocationQuantity || 0;
            const balance = Math.max(0, allocated - used);
            
            const row: any = {};
            if (userId) {
                row["PMR Code"] = pmrCode || "N/A";
                row["PMR Name"] = pmrName || "Unknown User";
            }
            row["Product Group"] = (sample.prodGroupProdSubGroup ?? sample.productGroup ?? "Uncategorized").toString().trim();
            row["Material Name"] = name;
            row["Allocated Quantity"] = allocated;
            row["Used Quantity"] = used;
            row["Remaining Balance"] = balance;
            return row;
        });

        const worksheet = XLSX.utils.json_to_sheet(dataToExport);
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, "Inventory Report");
        
        const fileName = userId && pmrCode 
            ? `Inventory_${pmrCode}_${format(new Date(), 'yyyy-MM-dd')}.xlsx`
            : `Inventory_Report_${format(new Date(), 'yyyy-MM-dd')}.xlsx`;
            
        XLSX.writeFile(workbook, fileName);

        toast({ title: "Report Exported", description: "The Excel file has been generated successfully." });
    };

    const handleDownloadAllPMRData = async () => {
        if (!db) return;
        setIsExportingAll(true);
        setExportProgress(0);
        
        try {
            const startOfQuarter = getStartOfQuarterISO();
            const [overridesSnap, samplesSnap] = await Promise.all([
                getDocs(query(collection(db, "individualAllocations"), limit(5000))),
                getDocs(query(collection(db, "marketingSamples"), limit(1000)))
            ]);

            const globalSamples = samplesSnap.docs.map(d => ({ 
                id: d.id, 
                name: (d.data().displayMaterialName || d.data().materialName || "Unknown").toString().trim(),
                group: (d.data().prodGroupProdSubGroup || d.data().productGroup || "Uncategorized").toString().trim(),
                qty: Number(d.data().allocationQuantity || 0)
            }));

            const overridesMap = new Map<string, number>();
            overridesSnap.docs.forEach(d => {
                const data = d.data();
                overridesMap.set(`${data.userId}_${data.sampleId}`, data.quantity);
            });

            const usageMap = new Map<string, Map<string, number>>(); 
            const pmrProfiles = Object.values(profiles).filter(p => p.role === 'PMR' || !p.role);
            let totalFetchedRecords = 0;
            let processedCount = 0;

            for (const pmr of pmrProfiles) {
                const userUsage = new Map<string, number>();
                let lastUserDoc = null;
                let finishedUser = false;

                while (!finishedUser) {
                    let userQ = query(
                        collection(db!, "coverageEntries"),
                        where("userId", "==", pmr.userId),
                        where("coverageDate", ">=", startOfQuarter),
                        orderBy("coverageDate"),
                        limit(500)
                    );

                    if (lastUserDoc) userQ = query(userQ, startAfter(lastUserDoc));

                    const userSnap = await getDocs(userQ);
                    if (userSnap.empty) {
                        finishedUser = true;
                        break;
                    }

                    userSnap.docs.forEach(d => {
                        const data = d.data() as CoverageEntry;
                        const process = (name?: string, qty?: number) => {
                            const key = String(name ?? "").toLowerCase().trim();
                            if (!key) return;
                            const qVal = Math.round(Number(qty || 0));
                            if (!isNaN(qVal) && qVal !== 0) {
                                userUsage.set(key, (userUsage.get(key) || 0) + qVal);
                            }
                        };
                        process(data.primarySampleName, data.primaryProductQty);
                        process(data.secondarySampleName, data.secondaryProductQty);
                        data.reminderProducts?.forEach(rp => rp?.sampleName && process(rp.sampleName, rp.quantity));
                    });

                    totalFetchedRecords += userSnap.docs.length;
                    lastUserDoc = userSnap.docs[userSnap.docs.length - 1];
                    if (userSnap.docs.length < 500) finishedUser = true;
                }
                usageMap.set(pmr.userId, userUsage);
                processedCount++;
                setExportProgress(Math.round((processedCount / pmrProfiles.length) * 100));
            }

            const exportRows: any[] = [];
            pmrProfiles.forEach(pmr => {
                const userUsage = usageMap.get(pmr.userId);
                globalSamples.forEach(sample => {
                    const overrideKey = `${pmr.userId}_${sample.id}`;
                    const allocated = overridesMap.has(overrideKey) ? overridesMap.get(overrideKey)! : sample.qty;
                    const used = userUsage?.get(sample.name.toLowerCase()) || 0;
                    const balance = Math.max(0, allocated - used);

                    exportRows.push({
                        "Employee Code": pmr.code || "PMR",
                        "PMR Name": `${pmr.lastName}, ${pmr.firstName}`,
                        "Email": pmr.email || "",
                        "Product Category": sample.group,
                        "Material Name": sample.name,
                        "Allocated Qty": allocated,
                        "Used Qty": used,
                        "Remaining Balance": balance
                    });
                });
            });

            const worksheet = XLSX.utils.json_to_sheet(exportRows);
            const workbook = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(workbook, worksheet, "PMR Inventory Audit");
            
            const wscols = [
                { wch: 15 }, { wch: 25 }, { wch: 25 }, { wch: 25 }, { wch: 30 }, { wch: 12 }, { wch: 10 }, { wch: 15 },
            ];
            worksheet['!cols'] = wscols;

            const fileName = `Organization_Inventory_Audit_${format(new Date(), 'yyyy-MM-dd')}.xlsx`;
            XLSX.writeFile(workbook, fileName);

            toast({ title: "Audit Exported", description: `Processed ${totalFetchedRecords} records across ${pmrProfiles.length} representatives.` });

        } catch (error) {
            console.error("Export all error:", error);
            toast({ variant: "destructive", title: "Export Failed", description: "The server timed out while aggregating organization data." });
        } finally {
            setIsExportingAll(false);
            setExportProgress(0);
        }
    };

    const handleUploadClick = () => fileInputRef.current?.click();

    const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file) return;
        setIsUploading(true);
        const reader = new FileReader();
        reader.onload = async (e) => {
            try {
                const data = new Uint8Array(e.target?.result as ArrayBuffer);
                const workbook = XLSX.read(data, { type: 'array' });
                const worksheet = workbook.Sheets[workbook.SheetNames[0]];
                const json: any[] = XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: "" });
                if (json.length < 2) throw new Error("Empty file");
                const headerRow = json[0].map((h: any) => (h ?? '').toString().toLowerCase().trim());
                const bodyRows = json.slice(1);
                
                const findCol = (keys: string[]) => headerRow.findIndex(h => keys.some(k => (h ?? "").toString().includes(k)));
                
                const colMap = {
                    group: findCol(['prodgroup', 'group', 'category']),
                    name: findCol(['displaymaterial', 'materialname', 'name', 'item']),
                    qty: findCol(['allocation', 'quantity', 'qty'])
                };
                
                if (colMap.name === -1 || colMap.qty === -1) throw new Error("Format mismatch. Please use the provided template.");
                
                const samplesToAdd: Omit<Q4Allocation, 'id'>[] = bodyRows.map(row => ({
                    prodGroupProdSubGroup: (row[colMap.group] ?? "Uncategorized").toString().trim(),
                    displayMaterialName: (row[colMap.name] ?? "").toString().trim(),
                    allocationQuantity: Math.round(Number(String(row[colMap.qty] ?? '0').replace(/[^0-9.]/g, ''))),
                    isGlobal: true 
                })).filter(s => s.displayMaterialName);
                
                if (samplesToAdd.length > 0) {
                    await addAllocationsBulk(samplesToAdd);
                    toast({ title: "Import Successful", description: `${samplesToAdd.length} products updated.` });
                }
            } catch (err) {
                toast({ variant: "destructive", title: "Upload Failed", description: String(err) });
            } finally {
                setIsUploading(false);
                if (fileInputRef.current) fileInputRef.current.value = "";
            }
        };
        reader.readAsArrayBuffer(file);
    };

    const handleEdit = (sample: Q4Allocation) => {
        setEditingSample({
            id: sample.id,
            productGroup: sample.prodGroupProdSubGroup,
            materialName: sample.displayMaterialName,
            allocationQuantity: sample.allocationQuantity,
            isGlobal: sample.isGlobal
        });
        setIsDialogOpen(true);
    };

    const handleAdd = () => {
        setEditingSample(undefined);
        setIsDialogOpen(true);
    };

    if (!mounted) {
        return (
            <div className="flex flex-col items-center justify-center p-20 gap-4">
                <Loader2 className="w-8 h-8 animate-spin text-primary" />
                <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">Initializing Marketing Samples...</p>
            </div>
        );
    }

    const renderMaterialTable = () => (
        <Table>
            <TableHeader className="bg-muted/20">
                <TableRow className="h-12 hover:bg-transparent">
                    {!readOnly && <TableHead className="w-12 pl-6" />}
                    <TableHead className={cn("font-bold text-foreground", readOnly && "pl-6")}>Material Name</TableHead>
                    <TableHead className="text-center font-bold text-foreground w-24">Alloc</TableHead>
                    <TableHead className="text-center font-bold text-foreground w-24">Used</TableHead>
                    <TableHead className="text-center font-bold text-foreground w-24">Bal</TableHead>
                    {!readOnly && <TableHead className="text-right pr-6">Actions</TableHead>}
                </TableRow>
            </TableHeader>
            <TableBody>
                {dataLoading ? (
                    <TableRow><TableCell colSpan={6} className="h-64 text-center"><Loader2 className="animate-spin mx-auto text-primary" /></TableCell></TableRow>
                ) : paginatedSamples.length > 0 ? (
                    paginatedSamples.map((sample) => {
                        const sId = sample.id;
                        const name = (sample.displayMaterialName ?? sample.materialName ?? "Unknown Item").toString().trim();
                        const group = (sample.prodGroupProdSubGroup ?? sample.productGroup ?? "Uncategorized").toString().trim();
                        const used = usedQuantities[name.toLowerCase()] || 0;
                        const bal = Math.max(0, (sample.allocationQuantity || 0) - used);
                        
                        return (
                            <TableRow key={sId} className="h-16 hover:bg-muted/30 border-b last:border-0">
                                {!readOnly && (
                                    <TableCell className="pl-6">
                                        <Checkbox 
                                            checked={selectedIds.includes(sId)}
                                            onCheckedChange={(checked) => checked ? setSelectedIds(p => [...p, sId]) : setSelectedIds(p => p.filter(i => i !== sId))}
                                        />
                                    </TableCell>
                                )}
                                <TableCell className={cn(readOnly && "pl-6")}>
                                    <div className="flex flex-col">
                                        <div className="flex items-center gap-2">
                                            <span className="font-bold text-sm">{name}</span>
                                            {!readOnly && !sample.isGlobal && (
                                                <Badge variant="outline" className="text-[8px] h-4 px-1 opacity-50 bg-orange-500/10 border-orange-500/20 text-orange-600">Private</Badge>
                                            )}
                                        </div>
                                        <span className="text-[10px] uppercase font-black text-primary opacity-70 tracking-tight">{group}</span>
                                    </div>
                                </TableCell>
                                <TableCell className="text-center">
                                    <div className="flex items-center justify-center gap-1.5">
                                        <span className="font-mono font-bold">{sample.allocationQuantity}</span>
                                    </div>
                                </TableCell>
                                <TableCell className="text-center font-mono font-bold text-orange-500">{used}</TableCell>
                                <TableCell className="text-center">
                                    <Badge variant={bal <= 0 ? "destructive" : "secondary"} className="font-mono font-black h-7 px-3">
                                        {bal}
                                    </Badge>
                                </TableCell>
                                {!readOnly && (
                                    <TableCell className="text-right pr-6">
                                        <div className="flex justify-end gap-1">
                                            <Button variant="ghost" size="icon" onClick={() => handleEdit(sample)} className="h-8 w-8 rounded-full">
                                                <Edit className="w-4 h-4 text-muted-foreground" />
                                            </Button>
                                            <AlertDialog>
                                                <AlertDialogTrigger asChild>
                                                    <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full text-destructive hover:bg-destructive/10">
                                                        <Trash2 className="w-4 h-4" />
                                                    </Button>
                                                </AlertDialogTrigger>
                                                <AlertDialogContent>
                                                    <AlertDialogHeader>
                                                        <AlertDialogTitle>Delete Material?</AlertDialogTitle>
                                                        <AlertDialogDescription>
                                                            Are you sure you want to remove <strong>{name}</strong> from the global inventory list? This action cannot be undone.
                                                        </AlertDialogDescription>
                                                    </AlertDialogHeader>
                                                    <AlertDialogFooter>
                                                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                                                        <AlertDialogAction onClick={() => deleteAllocationsBulk([sId])} className="bg-destructive text-white">Delete Item</AlertDialogAction>
                                                    </AlertDialogFooter>
                                                </AlertDialogContent>
                                            </AlertDialog>
                                        </div>
                                    </TableCell>
                                )}
                            </TableRow>
                        );
                    })
                ) : (
                    <TableRow>
                        <TableCell colSpan={6} className="h-64 text-center">
                            <div className="flex flex-col items-center gap-4 text-muted-foreground">
                                <Search className="w-10 h-10 opacity-10" />
                                <p className="italic">No products found matching filters.</p>
                            </div>
                        </TableCell>
                    </TableRow>
                )}
            </TableBody>
        </Table>
    );

    return (
        <div className="space-y-8 animate-in fade-in duration-500">
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
                <div className={cn("space-y-6", readOnly ? "lg:col-span-3" : "lg:col-span-2")}>
                    {isExportingAll && (
                        <Card className="border-2 border-primary/30 bg-primary/5 p-4 animate-in slide-in-from-top-2 duration-300">
                            <div className="space-y-3">
                                <div className="flex justify-between items-center text-xs font-black uppercase tracking-widest text-primary">
                                    <span className="flex items-center gap-2"><Loader2 className="w-3 h-3 animate-spin" /> Compiling Organization Audit</span>
                                    <span>{exportProgress}%</span>
                                </div>
                                <Progress value={exportProgress} className="h-2" />
                                <p className="text-[9px] text-muted-foreground italic">Aggregating consumption records across all territories. This may take a minute...</p>
                            </div>
                        </Card>
                    )}

                    <Card className="border-2 shadow-lg overflow-hidden">
                        <CardHeader className="bg-muted/30 border-b pb-6">
                            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                                <div className="space-y-1">
                                    <CardTitle className="text-2xl font-black font-headline text-primary flex items-center gap-2">
                                        <Package className="w-6 h-6" /> {readOnly ? "Master Material List" : "Inventory Management"}
                                    </CardTitle>
                                    <CardDescription>
                                        {readOnly ? "Items defined here are automatically assigned to all PMRs in the system." : "Control global distribution templates and specific representative overrides."}
                                    </CardDescription>
                                </div>
                                <div className="flex flex-wrap items-center gap-2 w-full max-w-lg justify-end">
                                    <div className="relative flex-1 min-w-[200px]">
                                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground w-4 h-4" />
                                        <Input 
                                            placeholder={!readOnly && activeTab === 'specific' ? "Search PMR name or material..." : "Search materials or groups..."} 
                                            className="pl-10 h-11 border-2 focus-visible:ring-primary rounded-xl"
                                            value={search}
                                            onChange={(e) => setSearch(e.target.value)}
                                        />
                                    </div>
                                    <Button variant="outline" size="icon" onClick={handleExportExcel} className="h-11 w-11 shrink-0 rounded-xl" title="Export current view to Excel">
                                        <FileSpreadsheet className="h-5 w-5" />
                                    </Button>
                                    
                                    {!readOnly && selectedIds.length > 0 && (
                                        <AlertDialog>
                                            <AlertDialogTrigger asChild>
                                                <Button variant="destructive" className="h-11 font-headline px-4 gap-2 rounded-xl shadow-lg animate-in zoom-in-95 duration-200">
                                                    <Trash2 className="w-4 h-4" />
                                                    Delete ({selectedIds.length})
                                                </Button>
                                            </AlertDialogTrigger>
                                            <AlertDialogContent>
                                                <AlertDialogHeader>
                                                    <AlertDialogTitle>Bulk Delete Items?</AlertDialogTitle>
                                                    <AlertDialogDescription>
                                                        You are about to remove <strong>{selectedIds.length}</strong> items from the global inventory list. This will affect the bag allocations for all representatives.
                                                    </AlertDialogDescription>
                                                </AlertDialogHeader>
                                                <AlertDialogFooter>
                                                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                                                    <AlertDialogAction onClick={handleDeleteBulk} className="bg-destructive text-white">Confirm Delete</AlertDialogAction>
                                                </AlertDialogFooter>
                                            </AlertDialogContent>
                                        </AlertDialog>
                                    )}

                                    {!readOnly && (
                                        <Button 
                                            variant="secondary" 
                                            onClick={handleDownloadAllPMRData} 
                                            disabled={isExportingAll || profilesLoading} 
                                            className="h-11 font-headline border-2 gap-2 rounded-xl"
                                        >
                                            {isExportingAll ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                                            Download All PMR Data
                                        </Button>
                                    )}
                                </div>
                            </div>
                        </CardHeader>
                        
                        {readOnly ? (
                            <div className="border-t">
                                <CardContent className="p-0">
                                    <div className="overflow-x-auto">
                                        {renderMaterialTable()}
                                    </div>
                                </CardContent>
                                {totalPages > 1 && (
                                    <div className="flex items-center justify-between p-4 border-t bg-muted/5">
                                        <p className="text-xs font-bold text-muted-foreground uppercase tracking-widest">Page <strong>{currentPage}</strong> of <strong>{totalPages}</strong></p>
                                        <div className="flex items-center gap-2">
                                            <Button variant="outline" size="sm" onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage === 1} className="border-2 rounded-xl h-10 px-4"><ChevronLeft className="h-4 w-4 mr-1" /> Prev</Button>
                                            <Button variant="outline" size="sm" onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))} disabled={currentPage === totalPages} className="border-2 rounded-xl h-10 px-4">Next <ChevronRight className="h-4 w-4 ml-1" /></Button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        ) : (
                            <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
                                <div className="bg-muted/10 border-b p-2">
                                    <TabsList className="bg-muted/50 p-1 rounded-xl w-full sm:w-fit">
                                        <TabsTrigger value="global" className="px-6 rounded-lg font-headline flex items-center gap-2">
                                            <Globe className="w-4 h-4" /> Global Template
                                        </TabsTrigger>
                                        <TabsTrigger value="specific" className="px-6 rounded-lg font-headline flex items-center gap-2">
                                            <User className="w-4 h-4" /> Specific PMR Assignments
                                        </TabsTrigger>
                                    </TabsList>
                                </div>

                                <TabsContent value="global" className="m-0">
                                    <CardContent className="p-0">
                                        <div className="overflow-x-auto">
                                            {renderMaterialTable()}
                                        </div>
                                    </CardContent>
                                    {totalPages > 1 && (
                                        <div className="flex items-center justify-between p-4 border-t bg-muted/5">
                                            <p className="text-xs font-bold text-muted-foreground uppercase tracking-widest">Page <strong>{currentPage}</strong> of <strong>{totalPages}</strong></p>
                                            <div className="flex items-center gap-2">
                                                <Button variant="outline" size="sm" onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage === 1} className="border-2 rounded-xl h-10 px-4"><ChevronLeft className="h-4 w-4 mr-1" /> Prev</Button>
                                                <Button variant="outline" size="sm" onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))} disabled={currentPage === totalPages} className="border-2 rounded-xl h-10 px-4">Next <ChevronRight className="h-4 w-4 ml-1" /></Button>
                                            </div>
                                        </div>
                                    )}
                                </TabsContent>

                                <TabsContent value="specific" className="m-0">
                                    <CardContent className="p-0">
                                        <div className="overflow-x-auto">
                                            <Table>
                                                <TableHeader className="bg-muted/20">
                                                    <TableRow className="h-12 hover:bg-transparent">
                                                        <TableHead className="pl-6 font-bold text-foreground">Representative</TableHead>
                                                        <TableHead className="font-bold text-foreground">Material Name</TableHead>
                                                        <TableHead className="text-center font-bold text-foreground w-24">Specific Qty</TableHead>
                                                        <TableHead className="text-right pr-6 font-bold text-foreground">Action</TableHead>
                                                    </TableRow>
                                                </TableHeader>
                                                <TableBody>
                                                    {loadingOverrides ? (
                                                        <TableRow><TableCell colSpan={4} className="h-64 text-center"><Loader2 className="animate-spin mx-auto text-primary" /></TableCell></TableRow>
                                                    ) : filteredOverrides.length > 0 ? (
                                                        filteredOverrides.map((override) => {
                                                            const pmr = profiles[override.userId];
                                                            const sample = allocations.find(a => a.id === override.sampleId);
                                                            const materialName = sample?.displayMaterialName || "Deleted Item";
                                                            const materialGroup = sample?.prodGroupProdSubGroup || "Uncategorized";

                                                            return (
                                                                <TableRow key={override.id} className="h-16 hover:bg-muted/30 border-b last:border-0">
                                                                    <TableCell className="pl-6">
                                                                        <div className="flex flex-col">
                                                                            <span className="font-bold text-sm">{pmr ? `${pmr.lastName}, ${pmr.firstName}` : "Unknown User"}</span>
                                                                            <span className="text-[10px] font-black uppercase text-muted-foreground tracking-widest">{pmr?.code || "PMR"}</span>
                                                                        </div>
                                                                    </TableCell>
                                                                    <TableCell>
                                                                        <div className="flex flex-col">
                                                                            <span className="font-bold text-sm">{materialName}</span>
                                                                            <span className="text-[10px] uppercase font-black text-primary/70">{materialGroup}</span>
                                                                        </div>
                                                                    </TableCell>
                                                                    <TableCell className="text-center font-mono font-black text-primary text-lg">
                                                                        {override.quantity}
                                                                    </TableCell>
                                                                    <TableCell className="text-right pr-6">
                                                                        <AlertDialog>
                                                                            <AlertDialogTrigger asChild>
                                                                                <Button variant="ghost" size="icon" className="text-destructive hover:bg-destructive/10 rounded-full">
                                                                                    <Trash2 className="w-4 h-4" />
                                                                                </Button>
                                                                            </AlertDialogTrigger>
                                                                            <AlertDialogContent>
                                                                                <AlertDialogHeader>
                                                                                    <AlertDialogTitle>Remove Specific Assignment?</AlertDialogTitle>
                                                                                    <AlertDialogDescription>
                                                                                        This will remove the custom override for Dr. {pmr?.lastName}'s bag. They will revert to the global template quantity for this item.
                                                                                    </AlertDialogDescription>
                                                                                </AlertDialogHeader>
                                                                                <AlertDialogFooter>
                                                                                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                                                                                    <AlertDialogAction onClick={() => handleDeleteOverride(override.id)} className="bg-destructive text-white">Remove Override</AlertDialogAction>
                                                                                </AlertDialogFooter>
                                                                            </AlertDialogContent>
                                                                        </AlertDialog>
                                                                    </TableCell>
                                                                </TableRow>
                                                            );
                                                        })
                                                    ) : (
                                                        <TableRow>
                                                            <TableCell colSpan={4} className="h-64 text-center">
                                                                <div className="flex flex-col items-center gap-2 text-muted-foreground">
                                                                    <User className="w-8 h-8 opacity-20" />
                                                                    <p className="italic">No specific PMR overrides found.</p>
                                                                </div>
                                                            </TableCell>
                                                        </TableRow>
                                                    )}
                                                </TableBody>
                                            </Table>
                                        </div>
                                    </CardContent>
                                </TabsContent>
                            </Tabs>
                        )}
                    </Card>
                </div>

                {!readOnly && (
                    <div className="space-y-6">
                        <div className="grid grid-cols-1 gap-4">
                            <Button onClick={handleAdd} className="h-14 text-lg font-black font-headline shadow-lg rounded-2xl gap-2 w-full">
                                <Plus className="w-5 h-5" /> Assign Single Item
                            </Button>
                        </div>

                        <Card className="border-2 shadow-lg bg-muted/20">
                            <CardHeader>
                                <CardTitle className="font-black font-headline text-lg flex items-center gap-2">
                                    <PackagePlus className="w-5 h-5 text-primary" /> Bulk Global Upload
                                </CardTitle>
                                <CardDescription>Mass assign items to all PMRs via Excel.</CardDescription>
                            </CardHeader>
                            <CardContent className="space-y-4">
                                <Button onClick={handleDownloadTemplate} variant="outline" className="w-full border-2 h-12 font-headline">
                                    <FileDown className="mr-2 h-5 w-5" /> Download Template
                                </Button>
                                <input type="file" ref={fileInputRef} onChange={handleFileChange} className="hidden" accept=".xlsx, .xls" />
                                <Button onClick={handleUploadClick} disabled={isUploading} className="w-full h-12 font-headline shadow-lg transition-all active:scale-95 bg-primary text-primary-foreground">
                                    {isUploading ? <><Loader2 className="mr-2 animate-spin" /> Processing...</> : <><FileUp className="mr-2 h-5 w-5" /> Import Material File</>}
                                </Button>
                            </CardContent>
                        </Card>

                        <div className="bg-primary/5 border-2 border-primary/20 p-4 rounded-2xl space-y-4">
                            <div className="flex items-center gap-2 text-primary font-black uppercase text-[10px] tracking-widest">
                                <Info className="w-3 h-3" /> System Strategy
                            </div>
                            <div className="space-y-3">
                                <div className="flex items-start gap-2">
                                    <Globe className="w-4 h-4 text-primary shrink-0 mt-0.5" />
                                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                                        <strong>Global Template:</strong> Standard stock levels for the whole team.
                                    </p>
                                </div>
                                <div className="flex items-start gap-2">
                                    <User className="w-4 h-4 text-primary shrink-0 mt-0.5" />
                                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                                        <strong>Private Assignment:</strong> Individual items visible only to the assigned PMR.
                                    </p>
                                </div>
                                <div className="flex items-start gap-2 p-3 bg-red-500/10 border border-red-500/20 rounded-xl mt-2">
                                    <ShieldAlert className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
                                    <p className="text-[10px] font-bold text-red-600 leading-tight">
                                        Private items are strictly hidden from Global sections and other representative accounts.
                                    </p>
                                </div>
                            </div>
                        </div>

                        <Button variant="outline" onClick={() => refetch()} disabled={dataLoading} className="w-full border-2 h-12 font-headline shadow-sm">
                            <RefreshCw className={cn("mr-2 h-4 w-4", dataLoading && "animate-spin")} /> Refresh Database
                        </Button>
                    </div>
                )}
            </div>

            <MarketingSampleDialog 
                isOpen={isDialogOpen} 
                onOpenChange={setIsDialogOpen} 
                onSave={() => {
                    refetch();
                    if (activeTab === "specific") fetchAllOverrides();
                }} 
                sample={editingSample}
            />
        </div>
    );
}
