'use client';

import React, { useState, useMemo, useRef, useEffect, useCallback } from "react";
import { useMarketingEvents } from "@/hooks/use-marketing-events";
import { useDoctors } from "@/hooks/use-doctors";
import { useAuth } from "@/hooks/use-auth";
import { useUserProfiles } from "@/hooks/use-user-profiles";
import { MarketingEventForm } from "./marketing-event-dialog";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { 
    Plus, 
    Calendar as CalendarIcon, 
    Pencil, 
    Trash2, 
    Presentation, 
    Loader2, 
    Users, 
    CheckCircle2, 
    XCircle,
    ChevronLeft,
    Camera,
    ImageIcon,
    Filter,
    Maximize2,
    ChevronDown,
    ChevronUp,
    Check,
    X,
    FileSpreadsheet,
    Edit,
    RotateCcw
} from "lucide-react";
import { format, parseISO } from "date-fns";
import type { MarketingEvent } from "@/lib/types";
import { cn, compressImage } from "@/lib/utils";
import { USER_DATA_MAP } from "@/lib/user-data";
import { MANAGER_TEAMS, ADMIN_UIDS, ADMIN_EMAILS } from "@/lib/admins";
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
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import Image from "next/image";
import { useToast } from "@/hooks/use-toast";
import * as XLSX from 'xlsx';
import { db } from "@/lib/firebase";
import { doc, getDoc } from "firebase/firestore";

const ZoomableImage = ({ src, alt }: { src: string; alt: string }) => {
  const [scale, setScale] = useState(1);
  const [origin, setOrigin] = useState({ x: 50, y: 50 });
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width) * 100;
      const y = ((e.clientY - rect.top) / rect.height) * 100;

      setOrigin({ x, y });

      const delta = e.deltaY > 0 ? -0.2 : 0.2;
      setScale((s) => Math.min(Math.max(s + delta, 1), 8));
    };

    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => el.removeEventListener("wheel", handleWheel);
  }, []);

  return (
    <div
      ref={containerRef}
      className="relative overflow-hidden w-full h-[70vh] rounded-2xl bg-black/10 border-2 border-white/5 cursor-crosshair group"
    >
      <div
        className="w-full h-full transition-transform duration-150 ease-out"
        style={{
          transform: `scale(${scale})`,
          transformOrigin: `${origin.x}% ${origin.y}%`,
        }}
      >
        <Image
          src={src}
          alt={alt}
          fill
          className="object-contain"
        />
      </div>
      <div className="absolute top-4 right-4 flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
        <Badge variant="secondary" className="bg-black/60 backdrop-blur-md text-white border-none font-mono">
            {Math.round(scale * 100)}%
        </Badge>
        <Button 
            size="icon" 
            variant="secondary" 
            className="h-8 w-8 rounded-full bg-black/60 hover:bg-primary border-none text-white"
            onClick={(e) => { e.stopPropagation(); setScale(1); setOrigin({ x: 50, y: 50 }); }}
        >
            <RotateCcw className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
};

interface MarketingEventsViewProps {
    userId?: string;
    readOnly?: boolean;
    pmrName?: string;
    isAdmin?: boolean;
    managerId?: string;
}

export function MarketingEventsView({ userId, readOnly = false, pmrName: propPmrName, isAdmin = false, managerId }: MarketingEventsViewProps) {
    const { user, profile } = useAuth();
    const { profiles: allProfiles } = useUserProfiles();
    const [selectedMonth, setSelectedMonth] = useState(() => format(new Date(), 'yyyy-MM'));
    const { events, loading, addEvent, updateEvent, deleteEvent } = useMarketingEvents(true, selectedMonth, userId, isAdmin);
    const { doctors } = useDoctors();
    const { toast } = useToast();
    
    const [view, setView] = useState<'list' | 'form'>('list');
    const [editingGroup, setEditingGroup] = useState<MarketingEvent[] | null>(null);
    const [activeTab, setActiveTab] = useState('pending');
    const [selectedQuarter, setSelectedQuarter] = useState<'all' | 'Q1' | 'Q2' | 'Q3' | 'Q4'>('all');
    const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
    
    const [completionDialog, setCompletionDialog] = useState<{ isOpen: boolean; group: MarketingEvent[] | null }>({
        isOpen: false,
        group: null
    });
    const [individualAttendance, setIndividualAttendance] = useState<Record<string, 'attended' | 'not-attended'>>({});
    const [proofPhoto, setProofPhoto] = useState<string | null>(null);
    const [isProcessing, setIsProcessing] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const [previewImage, setPreviewImage] = useState<{ src: string; title: string } | null>(null);

    const isGlobalMode = isAdmin && !userId;

    const months = useMemo(() => {
        const list = [];
        const currentYear = new Date().getFullYear();
        for (let i = -12; i <= 6; i++) {
            const date = new Date(currentYear, new Date().getMonth() + i, 1);
            list.push({
                value: format(date, 'yyyy-MM'),
                label: format(date, 'MMMM yyyy')
            });
        }
        return list;
    }, []);

    const getPmrName = (uid: string) => {
        const p = allProfiles[uid];
        if (p) return `${p.lastName}, ${p.firstName}`;
        const u = USER_DATA_MAP[uid];
        if (u) return `${u.lastName}, ${u.firstName}`;
        return "Unknown PMR";
    };

    const getPmrCode = (uid: string) => {
        const p = allProfiles[uid];
        if (p?.code && p.code !== 'PMR') return p.code;
        const u = USER_DATA_MAP[uid];
        if (u?.code) return u.code;
        return p?.code || "PMR";
    };

    const resolvedPmrName = useMemo(() => {
        if (propPmrName) return propPmrName;
        if (!userId || userId === user?.uid) {
            return profile ? `${profile.firstName} ${profile.lastName}` : (user?.email || "PMR");
        }
        return getPmrName(userId);
    }, [propPmrName, userId, user, profile, allProfiles]);

    const filteredEvents = useMemo(() => {
        let list = events;
        
        if (selectedQuarter !== 'all') {
            list = list.filter(e => e.quarter === selectedQuarter);
        }
        
        if (isGlobalMode) {
            const email = (user?.email ?? "").toLowerCase();
            const isSuperAdmin = ADMIN_UIDS.includes(user?.uid || "") || email === 'mbustamante@hovidinc.com' || ADMIN_EMAILS.some(e => (e ?? "").toLowerCase() === email) || profile?.role === 'Admin';
            const isMarketingOrHR = profile?.role === 'Marketing' || profile?.role === 'HR';
            
            const targetManagerId = managerId || user?.uid;
            
            if (!isSuperAdmin && !isMarketingOrHR) {
                if (!targetManagerId) return [];
                
                const teamIds = MANAGER_TEAMS[targetManagerId] || [];
                return list.filter(event => {
                    const eventUid = event.userId;
                    const pmrProfile = allProfiles[eventUid];
                    const isHardcoded = teamIds.includes(eventUid);
                    const isDynamic = pmrProfile?.managerId === targetManagerId;
                    return isHardcoded || isDynamic;
                });
            }
            
            if (managerId && managerId !== 'all' && (isSuperAdmin || isMarketingOrHR)) {
                 const teamIds = MANAGER_TEAMS[managerId] || [];
                 return list.filter(event => {
                    const eventUid = event.userId;
                    const pmrProfile = allProfiles[eventUid];
                    const isHardcoded = teamIds.includes(eventUid);
                    const isDynamic = pmrProfile?.managerId === managerId;
                    return isHardcoded || isDynamic;
                });
            }

            return list.filter(event => {
                const uid = event.userId;
                const pmrProfile = allProfiles[uid];
                const isInAnyTerritory = Object.values(MANAGER_TEAMS).some(team => 
                    team.some(pId => pId.trim() === uid)
                );
                const hasAssignedManager = pmrProfile?.managerId && pmrProfile.managerId !== 'none';
                return isInAnyTerritory || hasAssignedManager;
            });
        }
        
        return list;
    }, [events, selectedQuarter, isGlobalMode, allProfiles, user, profile, managerId]);

    const groupedEvents = useMemo(() => {
        const groups: Record<string, MarketingEvent[]> = {};
        
        filteredEvents.forEach(e => {
            const gid = e.groupId || e.id; 
            if (!groups[gid]) groups[gid] = [];
            groups[gid].push(e);
        });

        const sortedGroups = Object.values(groups).sort((a, b) => 
            new Date(b[0].eventDate).getTime() - new Date(a[0].eventDate).getTime()
        );

        return {
            pending: sortedGroups.filter(g => g[0].status === 'planned'),
            completed: sortedGroups.filter(g => g[0].status === 'completed'),
            canceled: sortedGroups.filter(g => g[0].status === 'cancelled')
        };
    }, [filteredEvents]);

    const handleAdd = () => {
        setEditingGroup(null);
        setView('form');
    };

    const handleEditGroup = (group: MarketingEvent[]) => {
        setEditingGroup(group);
        setView('form');
    };

    const toggleGroup = (groupId: string) => {
        setExpandedGroups(prev => {
            const next = new Set(prev);
            if (next.has(groupId)) next.delete(groupId);
            else next.add(groupId);
            return next;
        });
    };

    const handleOpenComplete = (group: MarketingEvent[]) => {
        const initialStatuses: Record<string, 'attended' | 'not-attended'> = {};
        group.forEach(event => {
            initialStatuses[event.id] = 'attended';
        });
        setIndividualAttendance(initialStatuses);
        setProofPhoto(null);
        setCompletionDialog({ isOpen: true, group });
    };

    const toggleIndividualAttendance = (eventId: string) => {
        setIndividualAttendance(prev => ({
            ...prev,
            [eventId]: prev[eventId] === 'attended' ? 'not-attended' : 'attended'
        }));
    };

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (file) {
            const reader = new FileReader();
            reader.onload = async (event) => {
                const base64 = event.target?.result as string;
                // AUTOMATIC COMPRESSION: Ensures photo document stays well under 1MB
                const compressed = await compressImage(base64);
                setProofPhoto(compressed);
            };
            reader.readAsDataURL(file);
        }
    };

    const handleSaveCompletion = async () => {
        if (!completionDialog.group || isProcessing) return;
        
        setIsProcessing(true);
        try {
            await Promise.all(completionDialog.group.map(event => {
                const status = individualAttendance[event.id];
                return updateEvent({
                    ...event,
                    status: 'completed',
                    attendanceStatus: status,
                    proofPhoto: proofPhoto || undefined
                });
            }));
            
            setCompletionDialog({ isOpen: false, group: null });
            setActiveTab('completed');
        } catch (error) {
            console.error("Failed to complete programs:", error);
            toast({ variant: 'destructive', title: "Process Failed", description: "Could not finalize the program records." });
        } finally {
            setIsProcessing(false);
        }
    };

    const handleCancelGroup = async (group: MarketingEvent[]) => {
        await Promise.all(group.map(event => updateEvent({ ...event, status: 'cancelled' })));
        setActiveTab('canceled');
    };

    const handleExportExcel = () => {
        const completedOnly = filteredEvents.filter(e => e.status === 'completed');

        if (completedOnly.length === 0) {
            toast({ 
                variant: "destructive", 
                title: "No Completed Data", 
                description: "Only completed sessions can be exported. Please finalize your events first." 
            });
            return;
        }

        const dataToExport = completedOnly.map(event => {
            const dateStr = event.eventDate ? format(parseISO(event.eventDate), 'yyyy-MM-dd') : 'N/A';
            const rawId = event.groupId || event.id;
            const simplifiedId = rawId.substring(rawId.length - 5).toUpperCase();
            
            const pmrNameForThisRow = isGlobalMode ? getPmrName(event.userId) : resolvedPmrName;
            const pmrCodeForThisRow = isGlobalMode ? getPmrCode(event.userId) : (profile?.code || "PMR");

            return {
                "Representative": pmrNameForThisRow,
                "PMR Code": pmrCodeForThisRow,
                "Batch ID": simplifiedId,
                "Quarter": event.quarter || "N/A",
                "Marketing Program": event.eventName,
                "Event Date": dateStr,
                "Doctor Name": `Dr. ${event.doctorFirstName} ${event.doctorLastName}`,
                "Enrollment": event.isListed ? "Masterlist" : "Guest",
                "Attendance": event.attendanceStatus === 'attended' ? 'ATTENDED' : 'NO-SHOW'
            };
        });

        dataToExport.sort((a, b) => a["Batch ID"].localeCompare(b["Batch ID"]) || a["Event Date"].localeCompare(b["Event Date"]));

        const worksheet = XLSX.utils.json_to_sheet(dataToExport);
        
        const wscols = [
            { wch: 25 }, { wch: 12 }, { wch: 10 }, { wch: 10 }, { wch: 30 }, { wch: 15 }, { wch: 25 }, { wch: 15 }, { wch: 15 }
        ];
        worksheet['!cols'] = wscols;

        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, "Completed Marketing Events");
        
        const fileName = isGlobalMode 
            ? `Global_Marketing_Events_${format(new Date(), 'yyyyMMdd')}.xlsx`
            : `${resolvedPmrName.replace(/\s+/g, '_')}_Completed_Events_${format(new Date(), 'yyyyMMdd')}.xlsx`;
            
        XLSX.writeFile(workbook, fileName);

        toast({ title: "Report Generated", description: "Excel file for completed sessions downloaded." });
    };

    const anyAttended = useMemo(() => {
        return Object.values(individualAttendance).some(v => v === 'attended');
    }, [individualAttendance]);

    const handleReconcileGroup = async (payload: { common: any, providers: any[] }) => {
        setIsProcessing(true);
        try {
            const groupId = editingGroup ? (editingGroup[0].groupId || editingGroup[0].id) : `batch_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
            
            const existingIds = editingGroup?.map(e => e.id) || [];
            const submittedEventIds = payload.providers.map(p => p.eventId).filter(Boolean);
            
            const toDelete = existingIds.filter(id => !submittedEventIds.includes(id));
            await Promise.all(toDelete.map(id => deleteEvent(id)));

            await Promise.all(payload.providers.map(p => {
                const eventPayload: any = {
                    groupId,
                    isListed: p.isListed,
                    doctorId: p.id,
                    doctorFirstName: p.firstName,
                    doctorLastName: p.lastName,
                    eventName: payload.common.eventName,
                    eventDate: payload.common.eventDate.toISOString(),
                    quarter: payload.common.quarter,
                    eventType: 'RTD',
                    status: 'planned'
                };

                if (p.eventId) {
                    const original = editingGroup?.find(e => e.id === p.eventId);
                    return updateEvent({ ...original, ...eventPayload, id: p.eventId });
                } else {
                    return addEvent(eventPayload);
                }
            }));

            setView('list');
            setActiveTab('pending');
            toast({ title: "Changes Saved", description: "Marketing event session updated successfully." });
        } catch (error) {
            console.error("Save failed:", error);
            toast({ variant: 'destructive', title: "Save Error", description: "Failed to sync program changes." });
        } finally {
            setIsProcessing(false);
        }
    };

    if (view === 'form') {
        return (
            <div className="w-full max-w-4xl mx-auto space-y-6">
                <Button variant="ghost" onClick={() => setView('list')} className="gap-2 mb-2 font-headline">
                    <ChevronLeft className="w-4 h-4" />
                    Back to Events
                </Button>
                <MarketingEventForm 
                    doctors={doctors}
                    initialGroup={editingGroup || undefined}
                    onCancel={() => setView('list')}
                    onSave={handleReconcileGroup}
                />
            </div>
        );
    }

    const currentGroups = activeTab === 'pending' ? groupedEvents.pending : 
                        activeTab === 'completed' ? groupedEvents.completed : 
                        groupedEvents.canceled;

    return (
        <div className="space-y-8 animate-in fade-in duration-500 w-full max-w-[1400px] mx-auto">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="space-y-1">
                    <h2 className="text-3xl font-black font-headline text-primary tracking-tight">
                        {isGlobalMode ? "Organization Marketing Events" : "Marketing Events"}
                    </h2>
                    <p className="text-sm text-muted-foreground">
                        {isGlobalMode ? "Monitor medical program activities logged across authorized territories." : "Manage and track medical program attendance across your territory."}
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                    {/* MONTH SELECTOR */}
                    <div className="flex items-center gap-2 bg-muted/50 p-1.5 rounded-xl border-2">
                        <CalendarIcon className="w-4 h-4 text-primary ml-2" />
                        <Select value={selectedMonth} onValueChange={setSelectedMonth}>
                            <SelectTrigger className="h-9 w-[180px] bg-transparent border-none shadow-none font-headline focus:ring-0">
                                <SelectValue placeholder="Select Month" />
                            </SelectTrigger>
                            <SelectContent>
                                {months.map(m => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}
                            </SelectContent>
                        </Select>
                    </div>

                    <div className="flex items-center gap-2 bg-muted/50 p-1.5 rounded-xl border-2">
                        <Filter className="w-4 h-4 text-primary ml-2" />
                        <Select value={selectedQuarter} onValueChange={(v: any) => setSelectedQuarter(v)}>
                            <SelectTrigger className="h-9 w-[140px] bg-transparent border-none shadow-none font-headline focus:ring-0">
                                <SelectValue placeholder="Quarter" />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="all">All Quarters</SelectItem>
                                <SelectItem value="Q1">Quarter 1</SelectItem>
                                <SelectItem value="Q2">Quarter 2</SelectItem>
                                <SelectItem value="Q3">Quarter 3</SelectItem>
                                <SelectItem value="Q4">Quarter 4</SelectItem>
                            </SelectContent>
                        </Select>
                    </div>
                    
                    <Button variant="outline" onClick={handleExportExcel} className="h-12 border-2 rounded-xl font-headline gap-2">
                        <FileSpreadsheet className="w-5 h-5 text-primary" />
                        Export Excel
                    </Button>
                    
                    {!readOnly && !isGlobalMode && (
                        <Button onClick={handleAdd} size="lg" className="h-12 rounded-xl font-headline shadow-xl gap-2 transition-all active:scale-95">
                            <Plus className="w-5 h-5" />
                            Log New Event
                        </Button>
                    )}
                </div>
            </div>

            <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
                <TabsList className="bg-muted/50 p-1 rounded-xl border-2 mb-6 w-full sm:w-fit overflow-x-auto justify-start scrollbar-hide flex-nowrap">
                    <TabsTrigger value="pending" className="px-8 rounded-lg font-headline whitespace-nowrap">Pending ({groupedEvents.pending.length})</TabsTrigger>
                    <TabsTrigger value="completed" className="px-8 rounded-lg font-headline whitespace-nowrap">Completed ({groupedEvents.completed.length})</TabsTrigger>
                    <TabsTrigger value="canceled" className="px-8 rounded-lg font-headline whitespace-nowrap">Canceled ({groupedEvents.canceled.length})</TabsTrigger>
                </TabsList>

                <TabsContent value={activeTab}>
                    <Card className="border-2 shadow-lg overflow-hidden">
                        <Table>
                            <TableHeader className="bg-muted/30">
                                <TableRow className="h-14">
                                    {isGlobalMode && <TableHead className="font-bold pl-6">Representative</TableHead>}
                                    <TableHead className={cn("font-bold", !isGlobalMode && "pl-6")}>Doctor's Name</TableHead>
                                    <TableHead className="font-bold">Quarter</TableHead>
                                    <TableHead className="font-bold">Marketing Event</TableHead>
                                    <TableHead className="font-bold text-center">Scheduled Date</TableHead>
                                    {activeTab === 'completed' && <TableHead className="font-bold text-center">Proof</TableHead>}
                                    <TableHead className="text-right pr-6">Actions</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {loading && currentGroups.length === 0 ? (
                                    <TableRow><TableCell colSpan={isGlobalMode ? 7 : 6} className="h-40 text-center"><Loader2 className="animate-spin inline-block mr-2" /> Loading program database...</TableCell></TableRow>
                                ) : currentGroups.length > 0 ? currentGroups.map((group) => {
                                    const firstEvent = group[0];
                                    const gid = firstEvent.groupId || firstEvent.id;
                                    const isExpanded = expandedGroups.has(gid);
                                    const isGroup = group.length > 1;

                                    const groupPhoto = group.find(e => e.proofPhoto)?.proofPhoto;
                                    const isGroupAttended = group.some(e => e.attendanceStatus === 'attended');

                                    return (
                                        <React.Fragment key={gid}>
                                            <TableRow className={cn("h-20 hover:bg-muted/20 border-b", isExpanded && "bg-muted/10")}>
                                                {isGlobalMode && (
                                                    <TableCell className="pl-6">
                                                        <div className="flex flex-col">
                                                            <span className="font-bold text-sm">{getPmrName(firstEvent.userId)}</span>
                                                            <span className="text-[10px] uppercase text-muted-foreground font-black tracking-widest">{getPmrCode(firstEvent.userId)}</span>
                                                        </div>
                                                    </TableCell>
                                                )}
                                                <TableCell className={cn("font-bold text-base", !isGlobalMode && "pl-6")}>
                                                    <div className="flex items-center gap-2">
                                                        <Button 
                                                            variant="ghost" 
                                                            size="sm" 
                                                            onClick={() => toggleGroup(gid)}
                                                            className="p-0 h-auto hover:bg-transparent text-primary flex items-center gap-2"
                                                        >
                                                            {isGroup ? `${group.length} Doctors Invited` : `Dr. ${firstEvent.doctorFirstName} ${firstEvent.doctorLastName}`}
                                                            {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                                                        </Button>
                                                    </div>
                                                </TableCell>
                                                <TableCell>
                                                    <Badge variant="outline" className="font-mono">{firstEvent.quarter || 'Q1'}</Badge>
                                                </TableCell>
                                                <TableCell>
                                                    <Badge variant="secondary" className="bg-primary/10 text-primary border-primary/20">{firstEvent.eventName}</Badge>
                                                </TableCell>
                                                <TableCell className="text-center text-sm font-medium text-muted-foreground">
                                                    {firstEvent.eventDate ? format(parseISO(firstEvent.eventDate), 'MMM d, yyyy') : 'N/A'}
                                                </TableCell>
                                                
                                                {activeTab === 'completed' && (
                                                    <TableCell className="text-center">
                                                        {groupPhoto ? (
                                                            <div className="flex justify-center">
                                                                <div 
                                                                    className="w-10 h-10 rounded border-2 border-primary/20 overflow-hidden relative group cursor-pointer hover:ring-2 hover:ring-primary transition-all"
                                                                    onClick={() => setPreviewImage({ src: groupPhoto, title: `Group Proof: ${firstEvent.eventName}` })}
                                                                >
                                                                    <Image src={groupPhoto} alt="Proof" fill className="object-cover" />
                                                                    <div className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                                                                        <Maximize2 className="w-3 h-3 text-white" />
                                                                    </div>
                                                                </div>
                                                            </div>
                                                        ) : <span className="text-xs text-muted-foreground">—</span>}
                                                    </TableCell>
                                                )}

                                                <TableCell className="text-right pr-6">
                                                    {!readOnly && !isGlobalMode && activeTab === 'pending' && (
                                                        <div className="flex justify-end gap-2">
                                                            <Button size="sm" variant="outline" onClick={() => handleEditGroup(group)} className="border-primary/30 text-primary hover:bg-primary/10 font-headline h-9">
                                                                <Edit className="w-3.5 h-3.5 mr-1.5" /> Edit
                                                            </Button>
                                                            <Button size="sm" onClick={() => handleOpenComplete(group)} className="bg-[#10b981] hover:bg-[#059669] font-headline h-9">
                                                                Complete
                                                            </Button>
                                                            <AlertDialog>
                                                                <AlertDialogTrigger asChild>
                                                                    <Button size="sm" variant="outline" className="border-destructive text-destructive hover:bg-destructive hover:text-white font-headline h-9">
                                                                        Cancel
                                                                    </Button>
                                                                </AlertDialogTrigger>
                                                                <AlertDialogContent>
                                                                    <AlertDialogHeader>
                                                                        <AlertDialogTitle>Cancel this event?</AlertDialogTitle>
                                                                        <AlertDialogDescription>This will move all {group.length} records in this batch to the Canceled section.</AlertDialogDescription>
                                                                    </AlertDialogHeader>
                                                                    <AlertDialogFooter>
                                                                        <AlertDialogCancel>Go Back</AlertDialogCancel>
                                                                        <AlertDialogAction onClick={() => handleCancelGroup(group)} className="bg-destructive text-white">Confirm Cancellation</AlertDialogAction>
                                                                    </AlertDialogFooter>
                                                                </AlertDialogContent>
                                                            </AlertDialog>
                                                        </div>
                                                    )}
                                                    {activeTab === 'completed' && (
                                                        <Badge variant={isGroupAttended ? 'default' : 'secondary'} className={cn(isGroupAttended ? "bg-green-600" : "opacity-50")}>
                                                            {isGroupAttended ? 'Attended' : 'Not Attended'}
                                                        </Badge>
                                                    )}
                                                    {activeTab === 'canceled' && (
                                                         <Badge variant="outline" className="border-destructive/30 text-destructive/50">Canceled</Badge>
                                                    )}
                                                </TableCell>
                                            </TableRow>

                                            {isExpanded && (
                                                <TableRow className="bg-muted/5">
                                                    <TableCell colSpan={isGlobalMode ? 7 : 6} className="p-0">
                                                        <div className="px-12 py-4 space-y-2 border-l-4 border-primary/20 animate-in slide-in-from-top-2 duration-300">
                                                            <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground mb-3">Providers in this report:</p>
                                                            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                                                                {group.map((e, idx) => (
                                                                    <AttendeeItem key={e.id} event={e} activeTab={activeTab} onPreview={setPreviewImage} />
                                                                ))}
                                                            </div>
                                                        </div>
                                                    </TableCell>
                                                </TableRow>
                                            )}
                                        </React.Fragment>
                                    );
                                }) : (
                                    <TableRow><TableCell colSpan={isGlobalMode ? 7 : 6} className="h-40 text-center text-muted-foreground italic">No entries found for {format(parseISO(selectedMonth + "-01"), 'MMMM yyyy')}.</TableCell></TableRow>
                                )}
                            </TableBody>
                        </Table>
                    </Card>
                </TabsContent>
            </Tabs>

            <Dialog open={completionDialog.isOpen} onOpenChange={(open) => !open && !isProcessing && setCompletionDialog({ isOpen: false, group: null })}>
                <DialogContent className="sm:max-w-xl max-h-[95vh] overflow-y-auto border-2 border-primary/20 shadow-2xl p-6">
                    <DialogHeader className="mb-6">
                        <DialogTitle className="font-headline text-xl flex items-center gap-2">
                            <CheckCircle2 className="text-green-500" /> Confirm Program Attendance
                        </DialogTitle>
                        <DialogDescription>
                            Review the guest list and indicate which providers successfully attended the session.
                        </DialogDescription>
                    </DialogHeader>
                    
                    <div className="space-y-8">
                        <div className="space-y-4">
                            <Label className="font-headline text-xs uppercase tracking-widest text-muted-foreground">Provider Attendance List</Label>
                            <div className="grid grid-cols-1 gap-2">
                                {completionDialog.group?.map(event => {
                                    const status = individualAttendance[event.id];
                                    return (
                                        <div 
                                            key={event.id} 
                                            className={cn(
                                                "flex items-center justify-between p-3 rounded-xl border-2 transition-all cursor-pointer",
                                                status === 'attended' ? "border-primary bg-primary/5" : "border-muted bg-muted/20 opacity-60"
                                            )}
                                            onClick={() => toggleIndividualAttendance(event.id)}
                                        >
                                            <div className="flex items-center gap-3">
                                                <div className={cn(
                                                    "h-5 w-5 rounded-full flex items-center justify-center border",
                                                    status === 'attended' ? "bg-primary border-primary text-white" : "border-muted-foreground text-transparent"
                                                )}>
                                                    <Check className="h-3 w-3" strokeWidth={3} />
                                                </div>
                                                <span className="font-bold text-sm">Dr. ${event.doctorFirstName} ${event.doctorLastName}</span>
                                            </div>
                                            <Badge variant={status === 'attended' ? "default" : "outline"} className="text-[10px]">
                                                {status === 'attended' ? "Present" : "No-Show"}
                                            </Badge>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>

                        {anyAttended && (
                            <div className="space-y-4 animate-in fade-in slide-in-from-top-2">
                                <Label className="font-headline text-xs uppercase text-primary font-black">Required Proof Photo (for Present Doctors)</Label>
                                <input type="file" ref={fileInputRef} onChange={handleFileChange} className="hidden" accept="image/*" />
                                
                                {proofPhoto ? (
                                    <div className="relative aspect-video w-full rounded-2xl border-2 overflow-hidden bg-muted group">
                                        <Image src={proofPhoto} alt="Proof Preview" fill className="object-contain" />
                                        <div className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                                            <Button variant="destructive" size="icon" className="h-12 w-12 rounded-full shadow-lg" onClick={() => setProofPhoto(null)} disabled={isProcessing}>
                                                <Trash2 className="w-6 h-6" />
                                            </Button>
                                        </div>
                                    </div>
                                ) : (
                                    <Button 
                                        variant="outline" 
                                        className="w-full h-40 border-dashed border-2 flex-col gap-3 rounded-2xl hover:bg-primary/5 hover:border-primary transition-all group" 
                                        onClick={() => fileInputRef.current?.click()} 
                                        disabled={isProcessing}
                                    >
                                        <div className="h-14 w-14 rounded-full bg-muted flex items-center justify-center group-hover:scale-110 transition-transform">
                                            <Camera className="w-7 h-7 text-muted-foreground group-hover:text-primary" />
                                        </div>
                                        <div className="text-center">
                                            <p className="text-sm font-bold">Capture or Upload Proof Photo</p>
                                            <p className="text-[10px] text-muted-foreground uppercase tracking-widest mt-1">Tap to access camera or gallery</p>
                                        </div>
                                    </Button>
                                )}
                            </div>
                        )}

                        {!anyAttended && (
                            <div className="bg-muted/50 p-6 rounded-xl border-2 border-dashed text-center">
                                <p className="text-sm text-muted-foreground italic font-medium">No doctors marked as present. No proof photo is required for this batch.</p>
                            </div>
                        )}
                    </div>

                    <DialogFooter className="mt-8 pt-6 border-t gap-3 flex flex-row items-center justify-end">
                        <Button variant="ghost" className="font-headline h-12 px-6" onClick={() => setCompletionDialog({ isOpen: false, group: null })} disabled={isProcessing}>
                            Close
                        </Button>
                        <Button 
                            className="font-headline h-12 px-10 shadow-xl" 
                            onClick={handleSaveCompletion}
                            disabled={(anyAttended && !proofPhoto) || isProcessing}
                        >
                            {isProcessing ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Finalizing...</> : "Finalize Program"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog open={!!previewImage} onOpenChange={(open) => !open && setPreviewImage(null)}>
                <DialogContent className="max-w-5xl p-0 overflow-hidden border-none bg-black/95 z-[1000] flex flex-col h-[90vh]">
                    <DialogHeader className="p-4 border-b border-white/10 shrink-0">
                        <DialogTitle className="text-white font-headline text-lg">{previewImage?.title}</DialogTitle>
                    </DialogHeader>
                    
                    <div className="flex-1 p-6 space-y-4 overflow-hidden">
                        <div className="flex items-center justify-between">
                            <Badge className="bg-primary text-primary-foreground font-headline text-sm px-4 py-1.5 shadow-lg border-2 border-primary/20">
                                {previewImage?.title}
                            </Badge>
                            <p className="text-[10px] text-white/40 font-black uppercase tracking-widest">Scroll wheel to zoom to cursor</p>
                        </div>
                        {previewImage?.src && (
                            <ZoomableImage src={previewImage.src} alt="Full Proof" />
                        )}
                    </div>

                    <div className="p-4 border-t border-white/10 flex justify-end shrink-0">
                        <Button variant="ghost" className="text-white hover:bg-white/10 font-headline" onClick={() => setPreviewImage(null)}>Close Preview</Button>
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}

function AttendeeItem({ event, activeTab, onPreview }: { event: MarketingEvent, activeTab: string, onPreview: (p: {src: string, title: string}) => void }) {
    const [proofUrl, setProofUrl] = useState<string | null>(event.proofPhoto || null);
    const [isLoadingProof, setIsLoadingProof] = useState(false);

    useEffect(() => {
        const fetchAtomicProof = async () => {
            if (activeTab !== 'completed' || proofUrl || !db) return;
            setIsLoadingProof(true);
            try {
                const proofRef = doc(db, "marketingEvents", event.id, "proofs", "data");
                const snap = await getDoc(proofRef);
                if (snap.exists()) {
                    setProofUrl(snap.data().proofPhoto);
                }
            } catch (e) {
                console.warn("Atomic fetch failed for event:", event.id);
            } finally {
                setIsLoadingProof(false);
            }
        };
        fetchAtomicProof();
    }, [event.id, activeTab, proofUrl]);

    return (
        <div className="flex items-center justify-between p-3 rounded-lg bg-background border shadow-sm">
            <div className="flex items-center gap-2 truncate">
                <div className="w-1.5 h-1.5 rounded-full bg-primary shrink-0" />
                <span className="text-sm font-bold truncate">Dr. ${event.doctorFirstName} ${event.doctorLastName}</span>
            </div>
            <div className="flex items-center gap-2">
                {activeTab === 'completed' && (
                    <>
                        {proofUrl && (
                            <Button 
                                variant="ghost" 
                                size="sm" 
                                className="h-6 w-6 p-0 text-primary hover:bg-primary/10"
                                onClick={() => onPreview({ src: proofUrl, title: `Proof: Dr. ${event.lastName}` })}
                            >
                                <Camera size={14} />
                            </Button>
                        )}
                        <Badge variant="outline" className={cn("text-[8px] h-4 shrink-0", event.attendanceStatus === 'attended' ? "border-green-500 text-green-600" : "opacity-50")}>
                            {event.attendanceStatus === 'attended' ? "Attended" : "No-Show"}
                        </Badge>
                    </>
                )}
                {activeTab === 'pending' && event.isListed && (
                    <Badge variant="outline" className="text-[8px] h-4 shrink-0 opacity-50">Masterlist</Badge>
                )}
            </div>
        </div>
    );
}
