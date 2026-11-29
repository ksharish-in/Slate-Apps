/**
 * Automated Vitest Suite for Slate Vault & Slate Verify:
 * 1. Multi-format document text extraction (TXT, CSV, XLSX OOXML, PPTX OOXML, unsupported/empty rejection)
 * 2. Section-aware overlapping chunking & pgvector literal formatting
 * 3. Private Storage tenant confinement & path traversal prevention
 * 4. SQL Migrations 0008 & 0009 RLS, private bucket, SECURITY INVOKER pgvector RPC, and immutable audit log checks
 * 5. Slate Verify Invoice vs. Purchase Order accuracy (exact match, vendor/PO/qty/description/tax/total/arithmetic/missing info)
 * 6. AI confidence governance invariant: high AI confidence NEVER suppresses rule discrepancies; low confidence ALWAYS requires human review
 * 7. Express API fail-closed authentication & CSRF guardrails + client bundle isolation check
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chunkDocumentSections } from '../lib/vault/chunker';
import { extractDocumentText } from '../lib/vault/extractors';
import { formatPgVectorLiteral } from '../lib/vault/processor';
import {
  SLATE_VAULT_STORAGE_BUCKET,
  assertStoragePathBelongsToTenant,
  buildVaultStoragePath,
  sanitizeVaultFileName,
} from '../lib/vault/storage';
import { compareInvoiceAgainstPurchaseOrder } from '../lib/verify/comparator';
import { extractStructuredFinancialDocDeterministic } from '../lib/verify/extractor';
import { createApiApp } from '../server/app';

const ROOT = process.cwd();
const ORG_A = '11111111-1111-4111-8111-111111111111';
const WS_A = '22222222-2222-4222-8222-222222222222';
const DOC_A = '33333333-3333-4333-8333-333333333333';
const ORG_B = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WS_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

describe('Slate Vault: Multi-Format Document Extraction & Chunking', () => {
  it('extracts plain text and CSV (including quoted commas) accurately', async () => {
    const txtBuffer = Buffer.from(
      'Vendor: Acme Industrial LLC\nInvoice Number: INV-2026-001\nTotal: $1,080.00\n',
      'utf8',
    );
    const txtRes = await extractDocumentText({
      buffer: txtBuffer,
      fileName: 'invoice.txt',
      mimeType: 'text/plain',
    });
    expect(txtRes.extension).toBe('txt');
    expect(txtRes.fullText).toContain('Acme Industrial LLC');
    expect(txtRes.wordCount).toBeGreaterThanOrEqual(8);

    const csvBuffer = Buffer.from(
      'Item Description,Qty,Unit Price,Line Total\n"Server Rack, 42U",2,$500.00,$1000.00\n',
      'utf8',
    );
    const csvRes = await extractDocumentText({
      buffer: csvBuffer,
      fileName: 'items.csv',
      mimeType: 'text/csv',
    });
    expect(csvRes.extension).toBe('csv');
    expect(csvRes.fullText).toContain('Server Rack, 42U');
    expect(csvRes.fullText).toContain('$1000.00');
  });

  it('extracts real OOXML XLSX spreadsheets via safe zip parser', async () => {
    const zip = new JSZip();
    zip.file(
      'xl/sharedStrings.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
       <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
         <si><t>Vendor</t></si>
         <si><t>Northwind Supply Inc.</t></si>
         <si><t>Total Amount</t></si>
       </sst>`,
    );
    zip.file(
      'xl/worksheets/sheet1.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
       <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
         <sheetData>
           <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
           <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>2450.50</v></c></row>
         </sheetData>
       </worksheet>`,
    );
    const xlsxBuffer = await zip.generateAsync({ type: 'nodebuffer' });

    const res = await extractDocumentText({
      buffer: xlsxBuffer,
      fileName: 'budget.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    expect(res.extension).toBe('xlsx');
    expect(res.fullText).toContain('Northwind Supply Inc.');
    expect(res.fullText).toContain('2450.50');
  });

  it('extracts real OOXML PPTX presentation slides in slide order', async () => {
    const zip = new JSZip();
    zip.file(
      'ppt/slides/slide1.xml',
      `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
         <p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Q4 Procurement Governance Review</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
       </p:sld>`,
    );
    zip.file(
      'ppt/slides/slide2.xml',
      `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
         <p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Mandatory Three-Way Match Policy</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
       </p:sld>`,
    );
    const pptxBuffer = await zip.generateAsync({ type: 'nodebuffer' });

    const res = await extractDocumentText({
      buffer: pptxBuffer,
      fileName: 'board-deck.pptx',
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    });
    expect(res.extension).toBe('pptx');
    expect(res.sections).toHaveLength(2);
    expect(res.sections[0].label).toBe('Slide 1');
    expect(res.sections[0].text).toContain('Q4 Procurement Governance Review');
    expect(res.sections[1].text).toContain('Mandatory Three-Way Match Policy');
  });

  it('rejects unsupported file types and empty files cleanly', async () => {
    await expect(
      extractDocumentText({
        buffer: Buffer.from('binary'),
        fileName: 'payload.exe',
        mimeType: 'application/octet-stream',
      }),
    ).rejects.toThrow(/Unsupported/i);

    await expect(
      extractDocumentText({
        buffer: Buffer.alloc(0),
        fileName: 'empty.txt',
        mimeType: 'text/plain',
      }),
    ).rejects.toThrow(/empty/i);
  });

  it('chunks multi-section documents with section labels and valid pgvector literal formatting', () => {
    const longParagraph =
      'Enterprise procurement compliance policy requires documented purchase orders. '.repeat(35);
    const chunks = chunkDocumentSections(
      [
        { label: 'Section 1', text: longParagraph },
        { label: 'Section 2', text: 'Invoices above $10,000 require director sign-off.' },
      ],
      { maxChunkChars: 600, overlapChars: 100 },
    );

    expect(chunks.length).toBeGreaterThanOrEqual(4);
    expect(chunks[0].pageOrSection).toBe('Section 1');
    expect(chunks[chunks.length - 1].pageOrSection).toBe('Section 2');
    expect(chunks.every((c) => c.tokenEstimate > 0)).toBe(true);

    expect(formatPgVectorLiteral([0.125, -0.5, 0.875])).toBe('[0.125,-0.5,0.875]');
    expect(() => formatPgVectorLiteral([Number.NaN, 0.5])).toThrow();
  });
});

describe('Slate Vault: Private Storage Confinement & Migration Security', () => {
  it('sanitizes filenames against path traversal and enforces tenant storage prefixes', () => {
    expect(SLATE_VAULT_STORAGE_BUCKET).toBe('slate-vault-private');

    const safeName = sanitizeVaultFileName('../../../../etc/passwd');
    expect(safeName).not.toContain('..');
    expect(safeName).not.toContain('/');

    const storagePath = buildVaultStoragePath({
      organizationId: ORG_A,
      workspaceId: WS_A,
      documentId: DOC_A,
      versionNumber: 2,
      fileName: '../secrets/Q4 Invoice (Final).pdf',
    });

    expect(storagePath.startsWith(`${ORG_A}/${WS_A}/${DOC_A}/v2/`)).toBe(true);
    expect(storagePath).not.toContain('..');

    // Same-tenant access allowed
    expect(() => assertStoragePathBelongsToTenant(storagePath, ORG_A, WS_A)).not.toThrow();

    // Cross-organization and cross-workspace access strictly blocked
    expect(() => assertStoragePathBelongsToTenant(storagePath, ORG_B, WS_A)).toThrow();
    expect(() => assertStoragePathBelongsToTenant(storagePath, ORG_A, WS_B)).toThrow();
    expect(() =>
      assertStoragePathBelongsToTenant(`${ORG_A}/${WS_A}/../${WS_B}/file.pdf`, ORG_A, WS_A),
    ).toThrow();
  });

  it('enforces RLS, private bucket, SECURITY INVOKER pgvector RPC, and immutable audit logs in migrations 0008 & 0009', () => {
    const m0008 = fs.readFileSync(
      path.join(ROOT, 'supabase/migrations/20261129000800_slate_vault_tables_and_storage.sql'),
      'utf8',
    );
    const m0009 = fs.readFileSync(
      path.join(ROOT, 'supabase/migrations/20261129000900_slate_verify_tables.sql'),
      'utf8',
    );

    for (const table of [
      'vault_knowledge_spaces',
      'vault_documents',
      'vault_document_versions',
      'vault_document_chunks',
      'vault_processing_jobs',
    ]) {
      expect(m0008).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`);
    }

    expect(m0008).toContain("'slate-vault-private'");
    expect(m0008).toContain('SECURITY INVOKER');
    expect(m0008).toContain('public.is_org_member(p_organization_id)');
    expect(m0008).toContain("public.has_org_permission(p_organization_id, 'vault.read')");

    for (const table of [
      'verify_templates',
      'verify_jobs',
      'verify_findings',
      'verify_audit_logs',
    ]) {
      expect(m0009).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`);
    }

    // Immutable audit trail: verify_audit_logs must NEVER grant UPDATE or DELETE policies
    const auditPolicySection = m0009.slice(m0009.indexOf('verify_audit_logs_select'));
    expect(/FOR UPDATE\s+USING/i.test(auditPolicySection)).toBe(false);
    expect(/FOR DELETE\s+USING/i.test(auditPolicySection)).toBe(false);
  });
});

describe('Slate Verify: Invoice vs. Purchase Order Extraction, Rules & AI Confidence Guardrails', () => {
  const cleanPoText = [
    'PURCHASE ORDER',
    'Vendor: Meridian Industrial Systems LLC',
    'PO Number: PO-2026-4410',
    'Date: 2026-10-15',
    'Currency: USD',
    'Line Items:',
    'Industrial Sensor Array | 4 | $250.00 | $1,000.00',
    'Calibration Service Kit | 2 | $100.00 | $200.00',
    'Subtotal: $1,200.00',
    'Tax (8%): $96.00',
    'Total Amount: $1,296.00',
  ].join('\n');

  const cleanInvoiceText = [
    'COMMERCIAL INVOICE',
    'Vendor: Meridian Industrial Systems',
    'Invoice Number: INV-99012',
    'PO Reference: PO-2026-4410',
    'Date: 2026-10-20',
    'Currency: USD',
    'Items:',
    'Industrial Sensor Array | 4 | $250.00 | $1,000.00',
    'Calibration Service Kit | 2 | $100.00 | $200.00',
    'Subtotal: $1,200.00',
    'Sales Tax: $96.00',
    'Total Due: $1,296.00',
  ].join('\n');

  it('reconciles a cleanly matching Invoice and Purchase Order (including legal-suffix normalization)', () => {
    const inv = extractStructuredFinancialDocDeterministic({
      text: cleanInvoiceText,
      documentRole: 'invoice',
      documentId: DOC_A,
      documentTitle: 'INV-99012',
    });
    const po = extractStructuredFinancialDocDeterministic({
      text: cleanPoText,
      documentRole: 'purchase_order',
      documentId: '44444444-4444-4444-8444-444444444444',
      documentTitle: 'PO-2026-4410',
    });

    const outcome = compareInvoiceAgainstPurchaseOrder(inv, po);
    expect(outcome.overallResult).toBe('passed');
    expect(outcome.findingCounts.critical).toBe(0);
    expect(outcome.findingCounts.high).toBe(0);
    expect(outcome.findingCounts.matches).toBeGreaterThanOrEqual(7);
    expect(outcome.requiresHumanReview).toBe(false);
  });

  it('detects vendor mismatch, missing invoice number, PO mismatch, quantity/description mismatch, tax/total discrepancy, and arithmetic error', () => {
    const faultyInvoiceText = [
      'Vendor: Apex Logistics Corp',
      'PO Reference: PO-2026-9999',
      'Currency: USD',
      'Industrial Sensor Array | 6 | $250.00 | $1,500.00',
      'Unordered Rush Courier Fee | 1 | $150.00 | $150.00',
      'Subtotal: $1,650.00',
      'Sales Tax: $180.00',
      'Total Due: $1,900.00', // arithmetic error: 1650 + 180 = 1830 != 1900
    ].join('\n');

    const inv = extractStructuredFinancialDocDeterministic({
      text: faultyInvoiceText,
      documentRole: 'invoice',
      documentTitle: 'Faulty Invoice',
    });
    const po = extractStructuredFinancialDocDeterministic({
      text: cleanPoText,
      documentRole: 'purchase_order',
      documentTitle: 'PO-2026-4410',
    });

    const outcome = compareInvoiceAgainstPurchaseOrder(inv, po);
    expect(outcome.overallResult).toBe('discrepancies_found');
    expect(outcome.requiresHumanReview).toBe(true);

    const ruleKeys = new Set(
      outcome.findings.filter((f) => f.category !== 'match').map((f) => f.ruleKey),
    );
    expect(ruleKeys.has('vendor_match')).toBe(true);
    expect(ruleKeys.has('invoice_number_present')).toBe(true);
    expect(ruleKeys.has('po_number_cross_reference')).toBe(true);
    expect(ruleKeys.has('line_items_quantity_and_description')).toBe(true);
    expect(ruleKeys.has('tax_amount_match')).toBe(true);
    expect(ruleKeys.has('total_amount_match')).toBe(true);
    expect(ruleKeys.has('arithmetic_consistency')).toBe(true);
  });

  it('NEVER treats high AI confidence as proof of correctness and ALWAYS escalates low confidence to human review', () => {
    const inv = extractStructuredFinancialDocDeterministic({
      text: cleanInvoiceText,
      documentRole: 'invoice',
      documentTitle: 'INV-99012',
    });
    const po = extractStructuredFinancialDocDeterministic({
      text: cleanPoText,
      documentRole: 'purchase_order',
      documentTitle: 'PO-2026-4410',
    });

    // Case A: AI claims 0.99 confidence on a wrong total — deterministic rule MUST STILL flag critical mismatch
    const highConfWrongTotalInv = {
      ...inv,
      totalAmount: { ...inv.totalAmount, value: 1496.0, confidence: 0.99 },
    };
    const outcomeA = compareInvoiceAgainstPurchaseOrder(highConfWrongTotalInv, po);
    expect(outcomeA.overallResult).toBe('discrepancies_found');
    expect(outcomeA.requiresHumanReview).toBe(true);
    expect(
      outcomeA.findings.some((f) => f.ruleKey === 'total_amount_match' && f.severity === 'critical'),
    ).toBe(true);

    // Case B: Values match identically, but AI extraction confidence is uncertain (0.60) -> MUST flag low_confidence & require human review
    const lowConfMatchingInv = {
      ...inv,
      totalAmount: { ...inv.totalAmount, confidence: 0.6 },
    };
    const outcomeB = compareInvoiceAgainstPurchaseOrder(lowConfMatchingInv, po);
    expect(outcomeB.requiresHumanReview).toBe(true);
    expect(
      outcomeB.findings.some(
        (f) => f.category === 'low_confidence' && f.requiresHumanReview === true,
      ),
    ).toBe(true);
  });
});

describe('Slate Vault & Verify: Express API Fail-Closed Security & Client Bundle Isolation', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = createApiApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr !== 'object') {
      throw new Error('Failed to start test HTTP server.');
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('rejects unauthenticated requests to Vault & Verify endpoints and blocks cross-origin CSRF', async () => {
    const vaultRes = await fetch(`${baseUrl}/api/vault/documents`);
    expect([401, 503]).toContain(vaultRes.status);

    const verifyRes = await fetch(`${baseUrl}/api/verify/jobs`);
    expect([401, 503]).toContain(verifyRes.status);

    const csrfRes = await fetch(`${baseUrl}/api/verify/jobs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example.com',
      },
      body: JSON.stringify({
        sourceDocumentId: DOC_A,
        targetDocumentId: WS_A,
      }),
    });
    expect(csrfRes.status).toBe(403);
  });

  it('ensures no client code in src/ imports server-only Vault/Verify modules or extraction binaries', () => {
    const srcRoot = path.join(ROOT, 'src');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name)) files.push(full);
      }
    };
    walk(srcRoot);

    const forbiddenRuntimeImport =
      /import\s+(?!type\b)[\s\S]*?from\s+['"][^'"]*(lib\/vault\/(extractors|storage|processor|service)|lib\/verify\/(extractor|service)|unpdf|mammoth|jszip|@google\/genai)['"]/;

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      expect(
        forbiddenRuntimeImport.test(content),
        `Forbidden server-only runtime import found in ${path.relative(ROOT, file)}`,
      ).toBe(false);
    }
  });
});
