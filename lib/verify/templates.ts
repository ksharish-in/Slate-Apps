/**
 * Slate Verify Built-in Verification Templates & Rule Catalog.
 *
 * Initial production workflow: Invoice vs. Purchase Order Verification (`invoice_vs_po_v1`),
 * combining deterministic rule-based validation with AI structured extraction and strict
 * human-in-the-loop governance for uncertain or high-impact discrepancies.
 */

import type { VerifyRuleDefinition } from './types';

export const DEFAULT_INVOICE_VS_PO_TEMPLATE_KEY = 'invoice_vs_po_v1';

export const DEFAULT_INVOICE_VS_PO_RULES: ReadonlyArray<VerifyRuleDefinition> = [
  {
    key: 'vendor_match',
    label: 'Vendor Legal Name Match',
    fieldName: 'vendor_name',
    ruleType: 'normalized_text_match',
    severity: 'high',
    enabled: true,
    description:
      'Invoice vendor name must match the Purchase Order supplier after legal-suffix normalization (LLC, Inc., Ltd., Corp.).',
  },
  {
    key: 'invoice_number_present',
    label: 'Invoice Number Present',
    fieldName: 'invoice_number',
    ruleType: 'required_presence',
    severity: 'high',
    enabled: true,
    description:
      'Invoice must carry a valid, non-empty invoice identifier for accounts payable auditability.',
  },
  {
    key: 'po_number_cross_reference',
    label: 'PO Number Cross-Reference',
    fieldName: 'purchase_order_number',
    ruleType: 'cross_reference_match',
    severity: 'high',
    enabled: true,
    description:
      'Purchase Order reference printed on the Invoice must match the Purchase Order number.',
  },
  {
    key: 'currency_consistency',
    label: 'Currency Consistency',
    fieldName: 'currency',
    ruleType: 'exact_match',
    severity: 'critical',
    enabled: true,
    description: 'Invoice and Purchase Order must use the same ISO 4217 currency code.',
  },
  {
    key: 'line_items_quantity_and_description',
    label: 'Line Items: Quantity, Description & Unit Price',
    fieldName: 'line_items',
    ruleType: 'line_items_match',
    severity: 'critical',
    enabled: true,
    toleranceAbsolute: 0.05,
    tolerancePercent: 0.5,
    description:
      'Every billed line item must match the Purchase Order in item description, billed quantity, and unit price; detects extra or missing items.',
  },
  {
    key: 'tax_amount_match',
    label: 'Tax Amount Reconciliation',
    fieldName: 'tax_amount',
    ruleType: 'numeric_tolerance',
    severity: 'high',
    enabled: true,
    toleranceAbsolute: 0.05,
    tolerancePercent: 0.5,
    description:
      'Invoice tax amount must reconcile with Purchase Order tax within $0.05 or 0.5% tolerance.',
  },
  {
    key: 'total_amount_match',
    label: 'Total Amount Reconciliation',
    fieldName: 'total_amount',
    ruleType: 'numeric_tolerance',
    severity: 'critical',
    enabled: true,
    toleranceAbsolute: 0.05,
    tolerancePercent: 0.5,
    highValueThreshold: 10_000,
    description:
      'Invoice grand total must match Purchase Order grand total within $0.05 or 0.5% tolerance; invoices >= $10,000 require human sign-off.',
  },
  {
    key: 'arithmetic_consistency',
    label: 'Internal Arithmetic Integrity',
    fieldName: 'arithmetic',
    ruleType: 'arithmetic_check',
    severity: 'critical',
    enabled: true,
    toleranceAbsolute: 0.05,
    description:
      'Verifies sum(line items) equals subtotal and (subtotal + tax) equals total independently on both documents.',
  },
  {
    key: 'ai_confidence_gate',
    label: 'Extraction Confidence & Governance Gate',
    fieldName: 'extraction_confidence',
    ruleType: 'confidence_gate',
    severity: 'medium',
    enabled: true,
    minConfidence: 0.85,
    description:
      'AI confidence is advisory only and never proves correctness. Any critical field below 85% extraction confidence requires mandatory human review.',
  },
];

export const DEFAULT_INVOICE_VS_PO_TEMPLATE_SPEC = {
  key: DEFAULT_INVOICE_VS_PO_TEMPLATE_KEY,
  name: 'Invoice vs. Purchase Order Verification',
  description:
    'Cross-document AP control comparing Vendor, Invoice #, PO #, Currency, Line Item Quantities & Descriptions, Tax, Total Amount, and internal arithmetic with mandatory human review gates.',
  sourceDocLabel: 'Invoice',
  targetDocLabel: 'Purchase Order',
  rules: [...DEFAULT_INVOICE_VS_PO_RULES],
};
