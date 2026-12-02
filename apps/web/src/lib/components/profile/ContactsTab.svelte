<!-- apps/web/src/lib/components/profile/ContactsTab.svelte -->
<script lang="ts">
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { onMount } from 'svelte';
	import {
		Users,
		Plus,
		Pencil,
		Trash2,
		Upload,
		FileText,
		RefreshCw,
		Download
	} from 'lucide-svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import TextInput from '$lib/components/ui/TextInput.svelte';
	import Textarea from '$lib/components/ui/Textarea.svelte';
	import FormField from '$lib/components/ui/FormField.svelte';
	import ConfirmationModal from '$lib/components/ui/ConfirmationModal.svelte';
	import ContactImportPreview from './ContactImportPreview.svelte';
	import TabHeader from './_shared/TabHeader.svelte';
	import SettingsCard from './_shared/SettingsCard.svelte';
	import { toastService } from '$lib/stores/toast.store';
	import type {
		ContactImportCommitResult,
		ContactImportNormalizedInput,
		ContactImportPreviewResult
	} from '$lib/types/profile-contacts';

	interface Props {
		onsuccess?: (event: { message: string }) => void;
		onerror?: (event: { message: string }) => void;
	}

	type ContactMethodRow = {
		id?: string;
		method_type?: string;
		label?: string | null;
		value_display?: string | null;
	};

	type ContactRow = {
		id: string;
		display_name: string;
		given_name?: string | null;
		family_name?: string | null;
		organization?: string | null;
		title?: string | null;
		relationship_label?: string | null;
		notes?: string | null;
		updated_at?: string | null;
		methods?: ContactMethodRow[];
	};

	let { onsuccess, onerror }: Props = $props();

	let contacts = $state<ContactRow[]>([]);
	let loadingContacts = $state(false);
	let savingContact = $state(false);
	let importPreviewLoading = $state(false);
	let importCommitLoading = $state(false);
	let editingContactId = $state<string | null>(null);
	let importPreview = $state<ContactImportPreviewResult | null>(null);
	let importCommitResult = $state<ContactImportCommitResult | null>(null);
	let selectedFile = $state<File | null>(null);
	let importWarning = $state<string | null>(null);

	let showDeleteContactConfirmation = $state(false);
	let pendingDelete = $state<{ id: string; name: string } | null>(null);

	let formState = $state({
		display_name: '',
		given_name: '',
		family_name: '',
		relationship_label: '',
		organization: '',
		title: '',
		phone: '',
		email: '',
		notes: ''
	});

	onMount(() => {
		void loadContacts();
	});

	async function parseApiData<T>(response: Response): Promise<T> {
		const payload = await response.json().catch(() => null);
		if (!response.ok || !payload?.success) {
			throw new Error(payload?.error || payload?.message || 'Request failed');
		}
		return (payload.data ?? {}) as T;
	}

	function buildContactPayload() {
		const methods = [];
		if (formState.phone.trim().length > 0) {
			methods.push({ method_type: 'phone', value: formState.phone.trim() });
		}
		if (formState.email.trim().length > 0) {
			methods.push({ method_type: 'email', value: formState.email.trim() });
		}

		// null (not undefined) so clearing a field on edit is sent and saved;
		// JSON drops undefined keys and the PATCH treats them as unchanged.
		return {
			display_name: formState.display_name.trim(),
			given_name: formState.given_name.trim() || null,
			family_name: formState.family_name.trim() || null,
			relationship_label: formState.relationship_label.trim() || null,
			organization: formState.organization.trim() || null,
			title: formState.title.trim() || null,
			notes: formState.notes.trim() || null,
			methods
		};
	}

	function resetForm() {
		formState = {
			display_name: '',
			given_name: '',
			family_name: '',
			relationship_label: '',
			organization: '',
			title: '',
			phone: '',
			email: '',
			notes: ''
		};
		editingContactId = null;
	}

	async function loadContacts() {
		loadingContacts = true;
		try {
			const response = await fetch('/api/profile/contacts?include_methods=true&limit=200');
			const data = await parseApiData<{ contacts?: ContactRow[] }>(response);
			contacts = Array.isArray(data.contacts) ? data.contacts : [];
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to load contacts';
			toastService.error(message);
			onerror?.({ message });
		} finally {
			loadingContacts = false;
		}
	}

	async function submitContactForm(event: Event) {
		event.preventDefault();
		if (savingContact) return;
		if (!formState.display_name.trim()) {
			const message = 'Display name is required.';
			toastService.error(message);
			onerror?.({ message });
			return;
		}

		savingContact = true;
		try {
			const payload = buildContactPayload();
			const response = editingContactId
				? await fetch(`/api/profile/contacts/${editingContactId}`, {
						method: 'PATCH',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify(payload)
					})
				: await fetch('/api/profile/contacts', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify(payload)
					});

			await parseApiData(response);
			const message = editingContactId ? 'Contact updated.' : 'Contact created.';
			toastService.success(message);
			onsuccess?.({ message });
			resetForm();
			await loadContacts();
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to save contact';
			toastService.error(message);
			onerror?.({ message });
		} finally {
			savingContact = false;
		}
	}

	function startEdit(contact: ContactRow) {
		editingContactId = contact.id;
		formState = {
			display_name: contact.display_name ?? '',
			given_name: contact.given_name ?? '',
			family_name: contact.family_name ?? '',
			relationship_label: contact.relationship_label ?? '',
			organization: contact.organization ?? '',
			title: contact.title ?? '',
			phone: '',
			email: '',
			notes: contact.notes ?? ''
		};
	}

	function requestArchiveContact(contact: ContactRow) {
		if (!contact?.id) return;
		pendingDelete = { id: contact.id, name: contact.display_name || 'this contact' };
		showDeleteContactConfirmation = true;
	}

	async function confirmArchiveContact() {
		const target = pendingDelete;
		if (!target) {
			showDeleteContactConfirmation = false;
			return;
		}

		try {
			const response = await fetch(`/api/profile/contacts/${target.id}`, {
				method: 'DELETE'
			});
			await parseApiData(response);
			const message = 'Contact deleted.';
			toastService.success(message);
			onsuccess?.({ message });
			if (editingContactId === target.id) resetForm();
			await loadContacts();
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to archive contact';
			toastService.error(message);
			onerror?.({ message });
		} finally {
			showDeleteContactConfirmation = false;
			pendingDelete = null;
		}
	}

	function cancelArchiveContact() {
		showDeleteContactConfirmation = false;
		pendingDelete = null;
	}

	function formatMethods(contact: ContactRow): string {
		const methods = Array.isArray(contact.methods) ? contact.methods : [];
		if (methods.length === 0) return 'No methods saved';
		return methods
			.slice(0, 3)
			.map((method) => {
				const methodType = method.method_type || 'method';
				const display = method.value_display || '***';
				return `${methodType}: ${display}`;
			})
			.join(' · ');
	}

	function formatLastUpdated(value?: string | null): string {
		if (!value) return 'Unknown';
		const parsed = new Date(value);
		if (Number.isNaN(parsed.getTime())) return 'Unknown';
		return parsed.toLocaleString();
	}

	function handleFileSelection(event: Event) {
		const input = event.target as HTMLInputElement;
		const file = input.files?.[0] ?? null;
		selectedFile = file;
		importPreview = null;
		importCommitResult = null;
		importWarning = null;
	}

	function downloadCsvTemplate() {
		const csvTemplate =
			'display_name,given_name,family_name,relationship_label,organization,title,phone,email,notes\n' +
			'Stacy Chen,Stacy,Chen,teammate,BuildOS,Product Manager,+14155551234,stacy@example.com,Primary project contact\n';
		const blob = new Blob([csvTemplate], { type: 'text/csv;charset=utf-8' });
		const url = URL.createObjectURL(blob);
		const anchor = document.createElement('a');
		anchor.href = url;
		anchor.download = 'contacts-import-template.csv';
		document.body.appendChild(anchor);
		anchor.click();
		document.body.removeChild(anchor);
		URL.revokeObjectURL(url);
	}

	async function previewImport() {
		if (!selectedFile || importPreviewLoading) return;
		importPreviewLoading = true;
		importCommitResult = null;
		importWarning = null;

		try {
			const formData = new FormData();
			formData.append('file', selectedFile);
			const response = await fetch('/api/profile/contacts/import/preview', {
				method: 'POST',
				body: formData
			});
			const data = await parseApiData<ContactImportPreviewResult>(response);
			importPreview = data;
			const message = `Preview ready: ${data.summary.ready} row(s) can be imported.`;
			toastService.success(message);
			onsuccess?.({ message });
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to preview CSV import';
			importWarning = message;
			toastService.error(message);
			onerror?.({ message });
		} finally {
			importPreviewLoading = false;
		}
	}

	function getReadyRowsForCommit(): Array<{
		row_number: number;
		action: 'create_new' | 'upsert_existing';
		normalized_input: ContactImportNormalizedInput;
		matched_contact_id?: string;
	}> {
		if (!importPreview) return [];
		return importPreview.rows.flatMap((row) => {
			if (
				row.status !== 'ready' ||
				(row.action !== 'create_new' && row.action !== 'upsert_existing') ||
				!row.normalized_input
			) {
				return [];
			}

			return [
				{
					row_number: row.row_number,
					action: row.action,
					normalized_input: row.normalized_input as ContactImportNormalizedInput,
					...(row.matched_contact_id
						? { matched_contact_id: row.matched_contact_id }
						: {})
				}
			];
		});
	}

	async function commitImport() {
		if (!importPreview || importCommitLoading) return;
		const rows = getReadyRowsForCommit();
		if (rows.length === 0) {
			const message = 'No ready rows to import.';
			toastService.error(message);
			onerror?.({ message });
			return;
		}

		importCommitLoading = true;
		try {
			const response = await fetch('/api/profile/contacts/import/commit', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ rows })
			});
			const data = await parseApiData<ContactImportCommitResult>(response);
			importCommitResult = data;
			await loadContacts();
			const message = `Import complete: ${data.summary.imported} row(s) imported.`;
			toastService.success(message);
			onsuccess?.({ message });
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to import contacts';
			toastService.error(message);
			onerror?.({ message });
		} finally {
			importCommitLoading = false;
		}
	}
</script>

<div class="space-y-4 sm:space-y-5">
	<TabHeader
		icon={Users}
		title="Contacts"
		description="People BuildOS remembers for you. Phone numbers and emails stay masked"
	/>

	<!-- Add/Edit Contact -->
	<SettingsCard
		title={editingContactId ? 'Edit contact' : 'Add contact'}
		icon={Pencil}
		labelledById="contacts-form-heading"
	>
		{#snippet actions()}
			{#if editingContactId}
				<Button variant="ghost" size="sm" onclick={resetForm}>Cancel edit</Button>
			{/if}
		{/snippet}

		<form class="space-y-4" onsubmit={submitContactForm}>
			<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
				<FormField
					uppercase={false}
					showOptional={false}
					label="Display name"
					labelFor="contact-display-name"
					required={true}
				>
					<TextInput
						id="contact-display-name"
						bind:value={formState.display_name}
						placeholder=""
						required
					/>
				</FormField>
				<FormField
					uppercase={false}
					showOptional={false}
					label="Relationship"
					labelFor="contact-relationship"
				>
					<TextInput
						id="contact-relationship"
						bind:value={formState.relationship_label}
						placeholder="e.g. teammate, client"
					/>
				</FormField>
				<FormField
					uppercase={false}
					showOptional={false}
					label="Given name"
					labelFor="contact-given-name"
				>
					<TextInput
						id="contact-given-name"
						bind:value={formState.given_name}
						placeholder=""
					/>
				</FormField>
				<FormField
					uppercase={false}
					showOptional={false}
					label="Family name"
					labelFor="contact-family-name"
				>
					<TextInput
						id="contact-family-name"
						bind:value={formState.family_name}
						placeholder=""
					/>
				</FormField>
				<FormField
					uppercase={false}
					showOptional={false}
					label="Organization"
					labelFor="contact-organization"
				>
					<TextInput
						id="contact-organization"
						bind:value={formState.organization}
						placeholder=""
					/>
				</FormField>
				<FormField
					uppercase={false}
					showOptional={false}
					label="Title"
					labelFor="contact-title"
				>
					<TextInput id="contact-title" bind:value={formState.title} placeholder="" />
				</FormField>
				<FormField
					uppercase={false}
					showOptional={false}
					label="Phone"
					labelFor="contact-phone"
				>
					<TextInput
						id="contact-phone"
						bind:value={formState.phone}
						type="tel"
						placeholder=""
					/>
				</FormField>
				<FormField
					uppercase={false}
					showOptional={false}
					label="Email"
					labelFor="contact-email"
				>
					<TextInput
						id="contact-email"
						bind:value={formState.email}
						type="email"
						placeholder=""
					/>
				</FormField>
			</div>
			<FormField
				uppercase={false}
				showOptional={false}
				label="Notes"
				labelFor="contact-notes"
			>
				<Textarea
					id="contact-notes"
					bind:value={formState.notes}
					placeholder=""
					rows={3}
					autoResize
				/>
			</FormField>
			{#if editingContactId}
				<p class="text-xs text-muted-foreground">
					Existing method values remain masked. Add a new phone/email value here if you
					need to update methods.
				</p>
			{/if}
			<div class="flex justify-end">
				<Button
					type="submit"
					variant="primary"
					size="sm"
					loading={savingContact}
					icon={Plus}
				>
					{editingContactId ? 'Save changes' : 'Add contact'}
				</Button>
			</div>
		</form>
	</SettingsCard>

	<!-- Bulk Upload -->
	<SettingsCard title="Import from CSV" icon={Upload} labelledById="contacts-bulk-upload-heading">
		{#snippet actions()}
			<Button variant="outline" size="sm" onclick={downloadCsvTemplate} icon={Download}>
				Download template
			</Button>
		{/snippet}

		<div class="space-y-4">
			<FormField
				uppercase={false}
				showOptional={false}
				label="CSV file"
				labelFor="contacts-csv-input"
			>
				<input
					id="contacts-csv-input"
					type="file"
					accept=".csv,text/csv"
					onchange={handleFileSelection}
					class="block w-full text-sm text-foreground rounded-md file:mr-3 file:py-2.5 file:px-3 file:rounded-md file:border-0 file:text-xs file:font-medium file:bg-muted file:text-foreground hover:file:bg-muted/70 file:cursor-pointer file:transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
				/>
			</FormField>

			<div class="flex flex-wrap items-center justify-end gap-2">
				<Button
					variant="outline"
					size="sm"
					icon={Upload}
					disabled={!selectedFile}
					loading={importPreviewLoading}
					onclick={previewImport}
				>
					Preview import
				</Button>
				<Button
					variant="primary"
					size="sm"
					icon={FileText}
					disabled={!importPreview || getReadyRowsForCommit().length === 0}
					loading={importCommitLoading}
					onclick={commitImport}
				>
					Confirm import
				</Button>
			</div>

			{#if importWarning}
				<p class="text-xs text-destructive">{importWarning}</p>
			{/if}

			{#if importPreview}
				<div class="space-y-3">
					<p class="text-sm text-muted-foreground">
						Rows: {importPreview.summary.total} · Ready: {importPreview.summary.ready} ·
						Skipped:
						{importPreview.summary.skipped} · Errors: {importPreview.summary.errors}
					</p>
					<ContactImportPreview rows={importPreview.rows} />
				</div>
			{/if}

			{#if importCommitResult}
				<p class="text-sm text-muted-foreground">
					Imported: {importCommitResult.summary.imported} · Failed: {importCommitResult
						.summary.failed}
				</p>
			{/if}
		</div>
	</SettingsCard>

	<!-- Saved Contacts -->
	<SettingsCard
		title="Saved contacts"
		description="{contacts.length} {contacts.length === 1 ? 'contact' : 'contacts'}"
		icon={Users}
		labelledById="contacts-saved-heading"
	>
		{#snippet actions()}
			<Button variant="outline" size="sm" onclick={loadContacts} icon={RefreshCw}>
				Refresh
			</Button>
		{/snippet}

		{#if loadingContacts}
			<p class="text-sm text-muted-foreground">Loading contacts…</p>
		{:else if contacts.length === 0}
			<p class="text-sm text-muted-foreground">
				No contacts yet. Add one above or import a CSV.
			</p>
		{:else}
			<div class="space-y-2">
				{#each contacts as contact (contact.id)}
					<div
						{@attach staggerIn()}
						class="border border-border rounded-lg p-3 hover:bg-muted/50 transition-colors"
					>
						<div class="flex flex-wrap items-start justify-between gap-3">
							<div class="min-w-0">
								<p class="font-medium text-sm text-foreground truncate">
									{contact.display_name}
								</p>
								<p class="text-xs text-muted-foreground mt-0.5 truncate">
									{[contact.relationship_label, contact.organization]
										.filter(Boolean)
										.join(' · ') || 'No details yet'}
								</p>
								<p class="text-xs text-muted-foreground mt-0.5 truncate">
									{formatMethods(contact)}
								</p>
								<p class="text-xs text-muted-foreground/70 mt-0.5 truncate">
									Updated {formatLastUpdated(contact.updated_at)}
								</p>
							</div>
							<div class="flex items-center gap-2">
								<Button
									variant="ghost"
									size="sm"
									icon={Pencil}
									onclick={() => startEdit(contact)}
								>
									Edit
								</Button>
								<Button
									variant="ghost"
									size="sm"
									icon={Trash2}
									class="text-muted-foreground hover:text-destructive"
									onclick={() => requestArchiveContact(contact)}
								>
									Archive
								</Button>
							</div>
						</div>
					</div>
				{/each}
			</div>
		{/if}
	</SettingsCard>
</div>

<!-- Archive Confirmation Modal -->
<ConfirmationModal
	isOpen={showDeleteContactConfirmation}
	title="Delete contact?"
	confirmText="Delete"
	cancelText="Cancel"
	confirmVariant="danger"
	onconfirm={confirmArchiveContact}
	oncancel={cancelArchiveContact}
>
	Delete {pendingDelete?.name ?? 'this contact'}? The contact is hidden now and erased for good
	after 30 days.
</ConfirmationModal>
