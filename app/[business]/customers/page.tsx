"use client";
import { useSearchFromUrl } from "@/lib/useSearchFromUrl";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Gift, Plus, Search, Star, Upload } from "lucide-react";
import IdentityDocumentField from "@/components/IdentityDocumentField";
import ImportModal, { type ImportColumnHelp } from "@/components/ImportModal";
import PhoneField from "@/components/PhoneField";
import { hasPermission } from "@/lib/businessAccess";
import { getErrorMessage } from "@/lib/errors";
import { formatPhoneDisplay } from "@/lib/phone";
import { formatMoney } from "@/lib/currency";
import { getArSummary, type ArSummaryResult } from "@/lib/reportsApi";
import {
  createCustomer,
  extractCustomerIdentityDocument,
  listCustomers,
  updateCustomer,
  type CustomerAddress,
  type CustomerItem,
} from "@/lib/customersApi";
import { useBusinessPermissions } from "@/lib/useBusinessPermissions";

type CustomerAddressDraft = Record<keyof CustomerAddress, string>;

type CreateCustomerFormState = {
  code: string;
  name: string;
  companyName: string;
  email: string;
  phone: string;
  taxNumber: string;
  currency: string;
  paymentTermsDays: string;
  creditLimit: string;
  identityDocumentType: string;
  identityDocumentNumber: string;
  notes: string;
  billingAddress: CustomerAddressDraft;
  shippingAddress: CustomerAddressDraft;
  identityDocumentFile: File | null;
};

const IDENTITY_DOCUMENT_TYPE_OPTIONS = [
  { value: "", labelKey: "identity_type_placeholder" },
  { value: "carte_id", labelKey: "identity_type_id_card" },
  { value: "passport", labelKey: "identity_type_passport" },
  { value: "permis", labelKey: "identity_type_license" },
  { value: "autre", labelKey: "identity_type_other" },
] as const;

const CUSTOMER_IMPORT_COLUMNS: ImportColumnHelp[] = [
  { name: "name", required: false, description: "Nom du client (au moins un de name/email/phone est requis)." },
  { name: "company_name", required: false, description: "Nom de l'entreprise." },
  { name: "email", required: false, description: "Sert a mettre a jour un client existant." },
  { name: "phone", required: false, description: "Numero de telephone." },
  { name: "tax_number", required: false, description: "Numero fiscal." },
  { name: "currency", required: false, description: "Devise du client." },
  { name: "payment_terms_days", required: false, description: "Delai de paiement en jours." },
  { name: "credit_limit", required: false, description: "Limite de credit." },
  { name: "notes", required: false, description: "Notes libres." },
  { name: "is_active", required: false, description: "1/0 (defaut: 1)." },
  { name: "billing_line1", required: false, description: "Adresse de facturation." },
  { name: "billing_city", required: false, description: "Ville de facturation." },
  { name: "billing_country", required: false, description: "Pays de facturation." },
];

function createEmptyAddressDraft(): CustomerAddressDraft {
  return {
    line1: "",
    line2: "",
    city: "",
    state: "",
    zip: "",
    country: "",
  };
}

function createEmptyCustomerForm(): CreateCustomerFormState {
  return {
    code: "",
    name: "",
    companyName: "",
    email: "",
    phone: "",
    taxNumber: "",
    currency: "",
    paymentTermsDays: "",
    creditLimit: "",
    identityDocumentType: "",
    identityDocumentNumber: "",
    notes: "",
    billingAddress: createEmptyAddressDraft(),
    shippingAddress: createEmptyAddressDraft(),
    identityDocumentFile: null,
  };
}

function createAddressDraftFromCustomer(address: CustomerAddress | null | undefined): CustomerAddressDraft {
  return {
    line1: address?.line1 ?? "",
    line2: address?.line2 ?? "",
    city: address?.city ?? "",
    state: address?.state ?? "",
    zip: address?.zip ?? "",
    country: address?.country ?? "",
  };
}

function createCustomerFormFromItem(item: CustomerItem): CreateCustomerFormState {
  return {
    code: item.code ?? "",
    name: item.name ?? "",
    companyName: item.companyName ?? "",
    email: item.email ?? "",
    phone: item.phone ?? "",
    taxNumber: item.taxNumber ?? "",
    currency: item.currency ?? "",
    paymentTermsDays:
      item.paymentTermsDays !== null && item.paymentTermsDays !== undefined
        ? String(item.paymentTermsDays)
        : "",
    creditLimit:
      item.creditLimit !== null && item.creditLimit !== undefined
        ? String(item.creditLimit)
        : "",
    identityDocumentType: item.identityDocumentType ?? "",
    identityDocumentNumber: item.identityDocumentNumber ?? "",
    notes: item.notes ?? "",
    billingAddress: createAddressDraftFromCustomer(item.billingAddress),
    shippingAddress: createAddressDraftFromCustomer(item.shippingAddress),
    identityDocumentFile: null,
  };
}

function getCustomerDisplayName(item: CustomerItem, fallback: string): string {
  const candidates = [
    item.name,
    item.companyName,
    item.email,
    item.phone,
    item.code,
  ];

  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }

  return fallback;
}

function getCustomerInitials(item: CustomerItem, fallback: string): string {
  const label = getCustomerDisplayName(item, fallback);
  const parts = label
    .split(/\s+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, 2);

  const initials = parts.map((part) => part[0]?.toUpperCase() ?? "").join("");
  return initials || "CL";
}

const CUSTOMER_FORM_STEPS = [
  { id: "identity", titleKey: "step_identity_title", descKey: "step_identity_desc" },
  { id: "addresses", titleKey: "step_addresses_title", descKey: "step_addresses_desc" },
  { id: "documents", titleKey: "step_management_title", descKey: "step_management_desc" },
] as const;

function composeImportedCustomerName(firstName: string, lastName: string): string {
  return [firstName.trim(), lastName.trim()].filter((value) => value.length > 0).join(" ");
}

export default function CustomersPage() {
  const t = useTranslations("customers");
  const params = useParams<{ business: string }>();
  const businessSlug = params?.business ?? "";
  const { loading: permissionsLoading, permissions: currentPermissions } = useBusinessPermissions(businessSlug);
  const [items, setItems] = useState<CustomerItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [page, setPage] = useState(1);
  const [lastPage, setLastPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [queryInput, setQueryInput] = useState("");
  const [query, setQuery] = useState("");
  useSearchFromUrl(setQuery, setQueryInput);
  const [activeFilter, setActiveFilter] = useState<"" | "1" | "0">("");
  const [form, setForm] = useState<CreateCustomerFormState>(() => createEmptyCustomerForm());
  const [formError, setFormError] = useState("");
  const [importingIdentity, setImportingIdentity] = useState(false);
  const [identityImportError, setIdentityImportError] = useState("");
  const [identityImportSuccess, setIdentityImportSuccess] = useState("");
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [formStep, setFormStep] = useState(0);
  const [editingCustomerId, setEditingCustomerId] = useState<string | null>(null);
  const [creditSummary, setCreditSummary] = useState<{ business: string; data: ArSummaryResult } | null>(null);
  const [creditError, setCreditError] = useState(false);
  const canReadCustomers = hasPermission(currentPermissions, ["customers.read", "customers.manage"]);
  const canCreateCustomers = hasPermission(currentPermissions, ["customers.create", "customers.manage"]);
  const canEditCustomers = hasPermission(currentPermissions, ["customers.edit", "customers.manage"]);
  const hasCustomerAccess = canReadCustomers || canCreateCustomers || canEditCustomers;
  const isCustomersReadOnly = canReadCustomers && !canCreateCustomers && !canEditCustomers;
  const canReadCredit = canReadCustomers && hasPermission(currentPermissions, "reports.read");
  const canReadLoyaltySettings = hasCustomerAccess && hasPermission(currentPermissions, "business.read");
  const visibleCredit = canReadCredit && creditSummary?.business === businessSlug ? creditSummary.data : null;
  const creditByCustomer = useMemo(
    () => new Map(visibleCredit?.rows.map((row) => [row.customerId, row.balance]) ?? []),
    [visibleCredit],
  );

  useEffect(() => {
    let mounted = true;
    async function loadCredit() {
      if (!businessSlug || permissionsLoading || !canReadCredit) return;
      setCreditSummary(null);
      setCreditError(false);
      try {
        const data = await getArSummary(businessSlug);
        if (mounted) setCreditSummary({ business: businessSlug, data });
      } catch {
        if (mounted) setCreditError(true);
      }
    }
    void loadCredit();
    return () => { mounted = false; };
  }, [businessSlug, canReadCredit, permissionsLoading]);

  useEffect(() => {
    let mounted = true;
    async function load() {
      if (!businessSlug || permissionsLoading) return;
      if (!canReadCustomers) {
        if (!mounted) return;
        setItems([]);
        setLastPage(1);
        setTotal(0);
        setLoading(false);
        return;
      }
      setLoading(true);
      setError("");
      try {
        const res = await listCustomers(businessSlug, {
          page,
          perPage: 20,
          q: query || undefined,
          isActive: activeFilter === "" ? undefined : activeFilter === "1",
        });
        if (!mounted) return;
        setItems(res.items);
        setLastPage(res.lastPage);
        setTotal(res.total);
      } catch (e) {
        if (mounted) setError(getErrorMessage(e, t("generic_error")));
      } finally {
        if (mounted) setLoading(false);
      }
    }
    void load();
    return () => {
      mounted = false;
    };
  }, [activeFilter, businessSlug, canReadCustomers, page, permissionsLoading, query, t]);
  const activeCount = useMemo(
    () => items.filter((item) => item.isActive).length,
    [items],
  );
  const editingCustomer = useMemo(
    () => items.find((item) => item.id === editingCustomerId) ?? null,
    [editingCustomerId, items],
  );
  const isEditingCustomer = editingCustomerId !== null;

  useEffect(() => {
    if (!isCreateModalOpen) return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setIsCreateModalOpen(false);
      setEditingCustomerId(null);
      setForm(createEmptyCustomerForm());
      setFormStep(0);
      setFormError("");
      setImportingIdentity(false);
      setIdentityImportError("");
      setIdentityImportSuccess("");
    };

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isCreateModalOpen]);

  async function refreshCustomers(targetPage = page) {
    if (!businessSlug || !canReadCustomers) return;
    const refresh = await listCustomers(businessSlug, {
      page: targetPage,
      perPage: 20,
      q: query || undefined,
      isActive: activeFilter === "" ? undefined : activeFilter === "1",
    });
    setItems(refresh.items);
    setLastPage(refresh.lastPage);
    setTotal(refresh.total);
  }

  function updateFormField<K extends keyof CreateCustomerFormState>(field: K, value: CreateCustomerFormState[K]) {
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  function updateFormAddress(section: "billingAddress" | "shippingAddress", field: keyof CustomerAddressDraft, value: string) {
    setForm((prev) => ({
      ...prev,
      [section]: {
        ...prev[section],
        [field]: value,
      },
    }));
  }

  function resetIdentityImportFeedback() {
    setImportingIdentity(false);
    setIdentityImportError("");
    setIdentityImportSuccess("");
  }

  function handleIdentityDocumentChange(file: File | null) {
    updateFormField("identityDocumentFile", file);
    setIdentityImportError("");
    setIdentityImportSuccess("");
  }

  async function handleIdentityImport() {
    if (!businessSlug) return;
    if (!form.identityDocumentFile) {
      setIdentityImportError(t("identity_missing"));
      setIdentityImportSuccess("");
      return;
    }

    setImportingIdentity(true);
    setIdentityImportError("");
    setIdentityImportSuccess("");
    try {
      const extracted = await extractCustomerIdentityDocument(businessSlug, form.identityDocumentFile);
      const importedName = composeImportedCustomerName(extracted.firstName, extracted.lastName);
      const hasImportedData =
        importedName.trim() !== "" ||
        extracted.address.trim() !== "" ||
        extracted.documentType.trim() !== "" ||
        extracted.documentNumber.trim() !== "";

      if (!hasImportedData) {
        setIdentityImportError(t("identity_no_data"));
        return;
      }

      setForm((prev) => ({
        ...prev,
        name: importedName.trim() !== "" ? importedName : prev.name,
        identityDocumentType: extracted.documentType.trim() !== "" ? extracted.documentType : prev.identityDocumentType,
        identityDocumentNumber:
          extracted.documentNumber.trim() !== "" ? extracted.documentNumber : prev.identityDocumentNumber,
        billingAddress: {
          ...prev.billingAddress,
          line1: extracted.address.trim() !== "" ? extracted.address : prev.billingAddress.line1,
        },
        shippingAddress: {
          ...prev.shippingAddress,
          line1: extracted.address.trim() !== "" ? extracted.address : prev.shippingAddress.line1,
        },
      }));

      setIdentityImportSuccess(t("identity_imported"));
    } catch (error) {
      setIdentityImportError(getErrorMessage(error, t("generic_error")));
    } finally {
      setImportingIdentity(false);
    }
  }

  function openCreateModal() {
    if (!canCreateCustomers) return;
    setEditingCustomerId(null);
    setForm(createEmptyCustomerForm());
    setFormError("");
    resetIdentityImportFeedback();
    setFormStep(0);
    setIsCreateModalOpen(true);
  }

  function closeCreateModal() {
    setIsCreateModalOpen(false);
    setEditingCustomerId(null);
    setForm(createEmptyCustomerForm());
    setFormStep(0);
    setFormError("");
    resetIdentityImportFeedback();
  }

  function openEditModal(item: CustomerItem) {
    if (!canEditCustomers) return;
    setEditingCustomerId(String(item.id));
    setForm(createCustomerFormFromItem(item));
    setFormError("");
    resetIdentityImportFeedback();
    setFormStep(0);
    setIsCreateModalOpen(true);
  }

  function validateFormStep(): boolean {
    return true;
  }

  function goToFormStep(step: number) {
    if (step < formStep) {
      setFormError("");
      setFormStep(step);
      return;
    }

    if (!validateFormStep()) return;

    setFormError("");
    setFormStep(step);
  }

  function goToNextFormStep() {
    if (!validateFormStep()) return;
    setFormError("");
    setFormStep((prev) => Math.min(prev + 1, CUSTOMER_FORM_STEPS.length - 1));
  }

  function goToPreviousFormStep() {
    setFormError("");
    setFormStep((prev) => Math.max(prev - 1, 0));
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!businessSlug || saving) return;
    if (isEditingCustomer && !canEditCustomers) {
      setFormError(t("no_edit_permission"));
      return;
    }
    if (!isEditingCustomer && !canCreateCustomers) {
      setFormError(t("no_create_permission"));
      return;
    }
    setSaving(true);
    setFormError("");
    setInfo("");
    try {
      const payload = {
        name: form.name.trim(),
        companyName: form.companyName.trim() || undefined,
        email: form.email.trim() || undefined,
        phone: form.phone.trim() || undefined,
        taxNumber: form.taxNumber.trim() || undefined,
        currency: form.currency.trim() || undefined,
        paymentTermsDays: form.paymentTermsDays.trim() ? Number(form.paymentTermsDays) : undefined,
        creditLimit: form.creditLimit.trim() ? Number(form.creditLimit) : undefined,
        identityDocumentType: form.identityDocumentType.trim() || undefined,
        identityDocumentNumber: form.identityDocumentNumber.trim() || undefined,
        notes: form.notes.trim() || undefined,
        billingAddress: form.billingAddress,
        shippingAddress: form.shippingAddress,
        identityDocumentFile: form.identityDocumentFile,
      };

      if (isEditingCustomer && editingCustomerId) {
        await updateCustomer(businessSlug, editingCustomerId, payload);
        closeCreateModal();
        setInfo(t("update_success"));
        await refreshCustomers(page);
      } else {
        await createCustomer(businessSlug, payload);
        closeCreateModal();
        setInfo(t("create_success"));
        setPage(1);
        await refreshCustomers(1);
      }
    } catch (e) {
      setFormError(getErrorMessage(e, t("generic_error")));
    } finally {
      setSaving(false);
    }
  }
  async function handleToggle(item: CustomerItem) {
    if (!businessSlug || !canEditCustomers) return;
    const id = String(item.id);
    setBusyId(id);
    setError("");
    setInfo("");
    try {
      const updated = await updateCustomer(businessSlug, id, {
        isActive: !item.isActive,
      });
      setItems((prev) => prev.map((row) => (row.id === id ? updated : row)));
    } catch (e) {
      setError(getErrorMessage(e, t("generic_error")));
    } finally {
      setBusyId("");
    }
  }

  const isLastFormStep = formStep === CUSTOMER_FORM_STEPS.length - 1;

  return (
    <div className="space-y-6">
      <section className="bg-white p-4 rounded-lg border border-slate-200">
        <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
          <div>
            <h1 className="text-xl font-semibold text-slate-900">{t("page_title")}</h1>
            <p className="text-slate-500 mt-1">{t("page_subtitle")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="text-sm text-slate-500">
              {t("count_summary", { total, active: activeCount })}
            </div>
          </div>
        </div>
      </section>
      {hasCustomerAccess ? (
        <section aria-label={t("reference.toolbar")} className="flex flex-wrap items-center gap-3">
          {canReadCustomers ? (
            <form
              className="flex min-w-0 flex-1 flex-wrap items-center gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                setQuery(queryInput.trim());
                setPage(1);
              }}
            >
              <div className="relative min-w-[200px] flex-1">
                <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={queryInput}
                  onChange={(event) => setQueryInput(event.target.value)}
                  placeholder={t("search_placeholder")}
                  aria-label={t("search_placeholder")}
                  className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-3 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                />
              </div>
              <select
                value={activeFilter}
                aria-label={t("table_status")}
                onChange={(event) => {
                  setActiveFilter(event.target.value as "" | "1" | "0");
                  setPage(1);
                }}
                className="rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
              >
                <option value="">{t("filter_all")}</option>
                <option value="1">{t("filter_active")}</option>
                <option value="0">{t("filter_inactive")}</option>
              </select>
              <button type="submit" className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                {t("filter_button")}
              </button>
            </form>
          ) : null}
          {canCreateCustomers ? (
            <button type="button" onClick={openCreateModal} className="inline-flex items-center gap-2 rounded-xl brand-primary-btn px-4 py-2.5 text-sm font-semibold text-white">
              <Plus aria-hidden="true" className="h-4 w-4" />
              {t("new_customer")}
            </button>
          ) : null}
          {canReadLoyaltySettings ? (
            <Link href={`/${businessSlug}/business#loyalty`} className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              <Gift aria-hidden="true" className="h-4 w-4 text-orange-500" />
              {t("reference.loyalty_rules")}
            </Link>
          ) : null}
          {canCreateCustomers ? (
            <button type="button" onClick={() => setImportOpen(true)} className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              <Upload aria-hidden="true" className="h-4 w-4" />
              {t("reference.import")}
            </button>
          ) : null}
        </section>
      ) : null}
      {!permissionsLoading && !hasCustomerAccess ? (
        <section className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {t("no_access")}
        </section>
      ) : null}
      {!permissionsLoading && !canReadCustomers && canCreateCustomers ? (
        <section className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800">
          {t("create_only_access")}
        </section>
      ) : null}
      {!permissionsLoading && isCustomersReadOnly ? (
        <section className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700">
          {t("read_only_access")}
        </section>
      ) : null}
      {error ? (
        <section className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}
        </section>
      ) : null}
      {info ? (
        <section className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
          {info}
        </section>
      ) : null}
      {isCreateModalOpen ? (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="customer-modal-title"
          onClick={closeCreateModal}
        >
          <form
            onSubmit={handleCreate}
            className="flex h-[calc(100dvh-1rem)] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 shadow-xl sm:max-h-[90vh] sm:h-auto sm:p-5"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex shrink-0 items-start justify-between gap-3">
              <div>
                <h2 id="customer-modal-title" className="text-lg font-bold text-slate-900">
                  {isEditingCustomer ? t("modal_edit_title") : t("modal_create_title")}
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                  {isEditingCustomer ? t("modal_edit_desc") : t("quick_create_desc")}
                </p>
              </div>
              <button
                type="button"
                onClick={closeCreateModal}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                {t("close")}
              </button>
            </div>

            {formError ? (
              <div className="mt-3 shrink-0 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700 sm:mt-4 sm:px-4 sm:py-3">
                {formError}
              </div>
            ) : null}

            <div className="mt-3 flex min-h-0 flex-1 flex-col space-y-3 sm:mt-4 sm:space-y-4">
              <div className="grid shrink-0 grid-cols-3 gap-2">
                {CUSTOMER_FORM_STEPS.map((step, index) => {
                  const isActive = index === formStep;
                  const isCompleted = index < formStep;

                  return (
                    <button
                      key={step.id}
                      type="button"
                      onClick={() => goToFormStep(index)}
                      className={`rounded-xl border px-2 py-2 text-left transition sm:px-4 sm:py-3 ${
                        isActive
                          ? "border-indigo-300 bg-indigo-50"
                          : isCompleted
                            ? "border-emerald-200 bg-emerald-50"
                            : "border-slate-200 bg-slate-50 hover:bg-slate-100"
                      }`}
                    >
                      <div className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-500 sm:text-xs sm:tracking-[0.2em]">
                        {t("step_label", { number: index + 1 })}
                      </div>
                      <div className="mt-1 text-xs font-bold text-slate-900 sm:text-sm">{t(step.titleKey)}</div>
                      <div className="mt-1 hidden text-xs text-slate-600 sm:block">{t(step.descKey)}</div>
                    </button>
                  );
                })}
              </div>

              <div className="hidden shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 sm:block">
                <div className="text-sm font-semibold text-slate-900">
                  {CUSTOMER_FORM_STEPS[formStep] ? t(CUSTOMER_FORM_STEPS[formStep].titleKey) : null}
                </div>
                <div className="mt-1 text-xs text-slate-600">
                  {CUSTOMER_FORM_STEPS[formStep] ? t(CUSTOMER_FORM_STEPS[formStep].descKey) : null}
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-hidden">
                <div
                  className="flex h-full transition-transform duration-300 ease-out"
                  style={{
                    width: `${CUSTOMER_FORM_STEPS.length * 100}%`,
                    transform: `translateX(-${formStep * (100 / CUSTOMER_FORM_STEPS.length)}%)`,
                  }}
                >
                    <div className="min-h-0 overflow-y-auto pr-1" style={{ width: `${100 / CUSTOMER_FORM_STEPS.length}%` }}>
                      <div className="space-y-3 sm:space-y-4">
                        <div className="grid gap-2.5 sm:grid-cols-2 sm:gap-3">
                          <input
                            value={form.name}
                            onChange={(event) => updateFormField("name", event.target.value)}
                            placeholder={t("name_placeholder")}
                            autoComplete="name"
                            maxLength={190}
                            className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 sm:col-span-2"
                          />
                          <input
                            value={form.companyName}
                            onChange={(event) => updateFormField("companyName", event.target.value)}
                            placeholder={t("company_placeholder")}
                            className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                          />
                          {isEditingCustomer ? (
                          <input
                            value={form.code}
                            readOnly
                            disabled
                            placeholder={isEditingCustomer ? t("code_placeholder_edit") : t("code_placeholder_new")}
                            className="w-full cursor-not-allowed rounded-xl border border-slate-200 bg-slate-100 px-3 py-2.5 text-slate-500 outline-none"
                          />
                          ) : null}
                          <input
                            value={form.email}
                            onChange={(event) => updateFormField("email", event.target.value)}
                            placeholder={t("email_placeholder")}
                            className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 sm:col-span-2"
                          />
                          <PhoneField
                            value={form.phone}
                            onChange={(value) => updateFormField("phone", value)}
                            placeholder={t("phone_placeholder")}
                          />
                          <input
                            value={form.taxNumber}
                            onChange={(event) => updateFormField("taxNumber", event.target.value)}
                            placeholder={t("tax_number_placeholder")}
                            className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                          />
                        </div>
                        <details className="rounded-xl border border-slate-200 p-3 space-y-3 sm:p-4">
                          <summary className="cursor-pointer text-sm font-semibold text-slate-700">{t("identity_section_title")} · {t("optional_details")}</summary>
                          <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                            <div className="space-y-1">
                              <h3 className="text-sm font-semibold text-slate-900">{t("identity_section_title")}</h3>
                              <p className="text-xs text-slate-500">{t("identity_section_desc")}</p>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleIdentityImport()}
                              disabled={importingIdentity || !form.identityDocumentFile}
                              className="rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              {importingIdentity ? t("import_in_progress") : t("import_button")}
                            </button>
                          </div>

                          {identityImportError ? (
                            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                              {identityImportError}
                            </div>
                          ) : null}
                          {identityImportSuccess ? (
                            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
                              {identityImportSuccess}
                            </div>
                          ) : null}

                          <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_260px] lg:items-start xl:grid-cols-[minmax(0,1fr)_300px]">
                            <div className="grid gap-2.5 sm:grid-cols-2 sm:gap-3">
                              <select
                                value={form.identityDocumentType}
                                onChange={(event) => updateFormField("identityDocumentType", event.target.value)}
                                className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                              >
                                {IDENTITY_DOCUMENT_TYPE_OPTIONS.map((option) => (
                                  <option key={option.value || "empty"} value={option.value}>
                                    {t(option.labelKey)}
                                  </option>
                                ))}
                              </select>
                              <input
                                value={form.identityDocumentNumber}
                                onChange={(event) => updateFormField("identityDocumentNumber", event.target.value)}
                                placeholder={t("identity_number_placeholder")}
                                className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                              />
                              {isEditingCustomer && editingCustomer?.identityDocumentUrl && !form.identityDocumentFile ? (
                                <a
                                  href={editingCustomer.identityDocumentUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex w-fit rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 sm:col-span-2"
                                >
                                  {t("view_current_document")}
                                </a>
                              ) : null}
                            </div>

                            <IdentityDocumentField
                              file={form.identityDocumentFile}
                              onFileChange={handleIdentityDocumentChange}
                              title={t("document_field_title")}
                              description={t("document_field_desc")}
                              className="h-fit"
                              compact
                            />
                          </div>
                        </details>
                      </div>
                    </div>

                  <div className="min-h-0 overflow-y-auto px-1" style={{ width: `${100 / CUSTOMER_FORM_STEPS.length}%` }}>
                    <div className="grid gap-3 md:grid-cols-2 sm:gap-4">
                      <div className="rounded-xl border border-slate-200 p-3 space-y-2.5 sm:p-4 sm:space-y-3">
                        <h3 className="text-sm font-semibold text-slate-900">{t("billing_address_title")}</h3>
                        <div className="grid gap-2.5 sm:grid-cols-2 sm:gap-3">
                          <input
                            value={form.billingAddress.line1}
                            onChange={(event) => updateFormAddress("billingAddress", "line1", event.target.value)}
                            placeholder={t("address_line1")}
                            className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 sm:col-span-2"
                          />
                          <input
                            value={form.billingAddress.line2}
                            onChange={(event) => updateFormAddress("billingAddress", "line2", event.target.value)}
                            placeholder={t("address_line2")}
                            className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 sm:col-span-2"
                          />
                          <input
                            value={form.billingAddress.city}
                            onChange={(event) => updateFormAddress("billingAddress", "city", event.target.value)}
                            placeholder={t("address_city")}
                            className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                          />
                          <input
                            value={form.billingAddress.state}
                            onChange={(event) => updateFormAddress("billingAddress", "state", event.target.value)}
                            placeholder={t("address_state")}
                            className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                          />
                          <input
                            value={form.billingAddress.zip}
                            onChange={(event) => updateFormAddress("billingAddress", "zip", event.target.value)}
                            placeholder={t("address_zip")}
                            className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                          />
                          <input
                            value={form.billingAddress.country}
                            onChange={(event) => updateFormAddress("billingAddress", "country", event.target.value)}
                            placeholder={t("address_country")}
                            className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                          />
                        </div>
                      </div>

                      <div className="rounded-xl border border-slate-200 p-3 space-y-2.5 sm:p-4 sm:space-y-3">
                        <h3 className="text-sm font-semibold text-slate-900">{t("shipping_address_title")}</h3>
                        <div className="grid gap-2.5 sm:grid-cols-2 sm:gap-3">
                          <input
                            value={form.shippingAddress.line1}
                            onChange={(event) => updateFormAddress("shippingAddress", "line1", event.target.value)}
                            placeholder={t("address_line1")}
                            className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 sm:col-span-2"
                          />
                          <input
                            value={form.shippingAddress.line2}
                            onChange={(event) => updateFormAddress("shippingAddress", "line2", event.target.value)}
                            placeholder={t("address_line2")}
                            className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 sm:col-span-2"
                          />
                          <input
                            value={form.shippingAddress.city}
                            onChange={(event) => updateFormAddress("shippingAddress", "city", event.target.value)}
                            placeholder={t("address_city")}
                            className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                          />
                          <input
                            value={form.shippingAddress.state}
                            onChange={(event) => updateFormAddress("shippingAddress", "state", event.target.value)}
                            placeholder={t("address_state")}
                            className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                          />
                          <input
                            value={form.shippingAddress.zip}
                            onChange={(event) => updateFormAddress("shippingAddress", "zip", event.target.value)}
                            placeholder={t("address_zip")}
                            className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                          />
                          <input
                            value={form.shippingAddress.country}
                            onChange={(event) => updateFormAddress("shippingAddress", "country", event.target.value)}
                            placeholder={t("address_country")}
                            className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="min-h-0 overflow-y-auto pl-1" style={{ width: `${100 / CUSTOMER_FORM_STEPS.length}%` }}>
                    <div className="grid gap-2.5 sm:grid-cols-2 sm:gap-3">
                      <input
                        value={form.currency}
                        onChange={(event) => updateFormField("currency", event.target.value)}
                        placeholder={t("currency_placeholder")}
                        className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                      />
                      <input
                        type="number"
                        min="0"
                        value={form.paymentTermsDays}
                        onChange={(event) => updateFormField("paymentTermsDays", event.target.value)}
                        placeholder={t("payment_terms_placeholder")}
                        className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                      />
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={form.creditLimit}
                        onChange={(event) => updateFormField("creditLimit", event.target.value)}
                        placeholder={t("credit_limit_placeholder")}
                        aria-describedby="customer-credit-help"
                        className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                      />
                      <p id="customer-credit-help" className="self-center text-xs text-slate-500">
                        Plafond dans la devise du client, toutes succursales comprises. Vide : sans plafond. Zéro : paiement intégral requis.
                      </p>
                      <textarea
                        value={form.notes}
                        onChange={(event) => updateFormField("notes", event.target.value)}
                        placeholder={t("notes_placeholder")}
                        rows={4}
                        className="w-full rounded-xl border border-slate-300 px-3 py-2.5 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 sm:col-span-2"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-3 flex shrink-0 items-center justify-between gap-2 border-t border-slate-100 pt-3 sm:mt-5 sm:pt-4">
              <button
                type="button"
                onClick={closeCreateModal}
                className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                {t("cancel")}
              </button>
              <div className="flex flex-wrap justify-end gap-2">
                {formStep > 0 ? (
                  <button
                    type="button"
                    onClick={goToPreviousFormStep}
                    className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    {t("previous")}
                  </button>
                ) : null}
                {!isLastFormStep ? (
                  <button
                    type="button"
                    onClick={goToNextFormStep}
                    className="rounded-xl brand-primary-btn px-4 py-2 text-sm font-semibold text-white"
                  >
                    {t("next")}
                  </button>
                ) : null}
                  <button
                    type="submit"
                    disabled={saving}
                    className="rounded-xl brand-primary-btn px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    {saving
                      ? isEditingCustomer
                        ? t("saving_update")
                        : t("saving_create")
                      : isEditingCustomer
                        ? t("submit_update")
                        : t("submit_create")}
                  </button>
              </div>
            </div>
          </form>
        </div>
      ) : null}

      <section className="bg-white p-4 rounded-lg border border-slate-200 space-y-4">
        {!canReadCustomers ? (
          <div className="rounded-xl border border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-600">
            {t("list_hidden")}
          </div>
        ) : null}
        {canReadCustomers ? (
          <>
          {canReadCredit && creditError ? (
            <p role="status" className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800">
              {t("reference.credit_error")}
            </p>
          ) : null}
          {loading ? (
            <div className="py-8 text-center text-slate-500">
              {t("loading")}
            </div>
          ) : items.length === 0 ? (
            <div className="py-8 text-center text-slate-500">
              {t("empty")}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1100px] whitespace-nowrap text-sm">
                <thead>
                  <tr className="text-left text-xs font-medium text-slate-600 bg-slate-50 border-b border-slate-200">
                    <th className="py-3 pr-3 font-semibold">{t("reference.table_code")}</th>
                    <th className="py-3 pr-3 font-semibold">{t("table_customer")}</th>
                    <th className="py-3 pr-3 font-semibold">{t("reference.table_phone")}</th>
                    <th className="py-3 pr-3 font-semibold">{t("reference.table_email")}</th>
                    <th className="py-3 pr-3 font-semibold">{t("reference.table_loyalty")}</th>
                    <th className="py-3 pr-3 font-semibold">{t("reference.table_credit")}</th>
                    <th className="py-3 pr-3 font-semibold">{t("table_status")}</th>
                    <th className="py-3 font-semibold">{t("table_actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => {
                    const busy = busyId === item.id;
                    const creditBalance = visibleCredit ? creditByCustomer.get(item.id) ?? 0 : null;
                    return (
                      <tr key={item.id} className="border-b border-slate-100 last:border-0 hover:bg-slate-50/70">
                        <td className="py-3 pr-3 font-medium text-slate-600">{item.code || "-"}</td>
                        <td className="py-3 pr-3">
                          <div className="flex items-center gap-2">
                            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-700">
                              {getCustomerInitials(item, t("default_customer_name"))}
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-slate-800">
                                {getCustomerDisplayName(item, t("default_customer_name"))}
                              </span>
                              {item.companyName && item.companyName !== getCustomerDisplayName(item, t("default_customer_name")) ? (
                                <span className="text-xs text-slate-500">({item.companyName})</span>
                              ) : null}
                            </div>
                          </div>
                        </td>
                        <td className="py-3 pr-3 text-slate-600">
                          {formatPhoneDisplay(item.phone) || "-"}
                        </td>
                        <td className="py-3 pr-3 text-slate-600">
                          {item.email || "-"}
                        </td>
                        <td className="py-3 pr-3">
                          <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-blue-100 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700">
                            <Star aria-hidden="true" className="h-3.5 w-3.5 fill-orange-400 text-orange-400" />
                            {t("reference.points_balance", { count: item.loyaltyPointsBalance })}
                          </span>
                        </td>
                        <td className="py-3 pr-3">
                          {creditBalance === null ? (
                            <span className="text-xs text-slate-400" title={!canReadCredit ? t("reference.credit_restricted") : creditError ? t("reference.credit_error") : t("reference.credit_loading")}>
                              {canReadCredit && !creditError ? "…" : "—"}
                            </span>
                          ) : (
                            <span className={`inline-flex whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-semibold ${creditBalance > 0 ? "border-rose-200 bg-rose-50 text-rose-700" : "border-emerald-200 bg-emerald-50 text-emerald-700"}`}>
                              {creditBalance > 0 ? formatMoney(creditBalance, visibleCredit?.currency) : t("reference.credit_clear")}
                            </span>
                          )}
                        </td>
                        <td className="py-3 pr-3">
                          <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-medium ${item.isActive ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>
                            {item.isActive ? t("status_active") : t("status_inactive")}
                          </span>
                        </td>
                        <td className="py-3">
                          <div className="flex items-center gap-2">
                            {canEditCustomers ? (
                              <>
                                <button
                                  onClick={() => {
                                    openEditModal(item);
                                  }}
                                  disabled={busy}
                                  title={t("edit_action")}
                                  aria-label={t("edit_action")}
                                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                                >
                                  <i
                                    className="fa-solid fa-pen-to-square"
                                    aria-hidden="true"
                                  />
                                </button>
                                <button
                                  onClick={() => {
                                    void handleToggle(item);
                                  }}
                                  disabled={busy}
                                  title={item.isActive ? t("deactivate_action") : t("activate_action")}
                                  aria-label={
                                    item.isActive ? t("deactivate_action") : t("activate_action")
                                  }
                                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                                >
                                  <i
                                    className={
                                      item.isActive
                                        ? "fa-solid fa-user-slash"
                                        : "fa-solid fa-user-check"
                                    }
                                    aria-hidden="true"
                                  />
                                </button>
                              </>
                            ) : (
                              <span className="text-xs text-slate-400">{t("read_only_label")}</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex items-center justify-between">
            <div className="text-xs text-slate-500">
              {t("page_indicator", { page, lastPage: Math.max(1, lastPage) })}
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPage((prev) => Math.max(1, prev - 1))}
                disabled={page <= 1 || loading}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {t("previous")}
              </button>
              <button
                onClick={() => setPage((prev) => Math.min(lastPage, prev + 1))}
                disabled={page >= lastPage || loading}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {t("next")}
              </button>
            </div>
          </div>
          </>
        ) : null}
      </section>
      {businessSlug ? (
        <ImportModal
          open={importOpen}
          onClose={() => setImportOpen(false)}
          business={businessSlug}
          entityPath="customers"
          title="Importer des clients"
          templateFilename="modele_clients.csv"
          columnsHelp={CUSTOMER_IMPORT_COLUMNS}
          onImported={() => void refreshCustomers(page)}
        />
      ) : null}
    </div>
  );
}
