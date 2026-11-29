/**
 * Slate Verify Deterministic Rule-Based Comparison Engine.
 *
 * CRITICAL GOVERNANCE INVARIANT:
 * - AI confidence is strictly an advisory indicator and is NEVER treated as proof of correctness.
 * - Every numeric, identifier, vendor, line-item, and arithmetic check is evaluated
 *   deterministically by rule code regardless of how high AI confidence is.
 * - Uncertain fields (confidence below threshold) OR high-impact discrepancies ALWAYS set
 *   `requiresHumanReview = true`.
 */

import { DEFAULT_INVOICE_VS_PO_RULES } from './templates';
import type {
  ComparisonOutcome,
  ExtractedFinancialDocument,
  ExtractedLineItem,
  VerificationFindingDraft,
  VerifyFindingCounts,
  VerifyOverallResult,
  VerifyRuleDefinition,
} from './types';

function normalizeVendorName(value: string): string {
  return value
    .toLowerCase()
    .replace(/\b(inc\.?|incorporated|llc|l\.l\.c\.?|ltd\.?|limited|corp\.?|corporation|co\.?|company|plc|gmbh)\b/gi, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeIdentifier(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function normalizeDescription(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenJaccardSimilarity(a: string, b: string): number {
  const setA = new Set(normalizeDescription(a).split(' ').filter((t) => t.length >= 2));
  const setB = new Set(normalizeDescription(b).split(' ').filter((t) => t.length >= 2));
  if (setA.size === 0 && setB.size === 0) return 1;
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function formatMoney(amount: number | null, currency?: string | null): string | null {
  if (amount === null || !Number.isFinite(amount)) return null;
  const code = currency ? `${currency.toUpperCase()} ` : '';
  return `${code}${amount.toFixed(2)}`;
}

function withinTolerance(
  a: number,
  b: number,
  toleranceAbsolute = 0.05,
  tolerancePercent = 0.5,
): { ok: boolean; diff: number; pctDiff: number } {
  const diff = Number(Math.abs(a - b).toFixed(2));
  const denom = Math.max(Math.abs(a), Math.abs(b), 0.01);
  const pctDiff = (diff / denom) * 100;
  const ok = diff <= toleranceAbsolute || pctDiff <= tolerancePercent;
  return { ok, diff, pctDiff };
}

function getRule(
  rules: ReadonlyArray<VerifyRuleDefinition>,
  key: string,
): VerifyRuleDefinition | undefined {
  return rules.find((r) => r.key === key && r.enabled);
}

/**
 * Deterministically compares an extracted Invoice against an extracted Purchase Order.
 */
export function compareInvoiceAgainstPurchaseOrder(
  invoice: ExtractedFinancialDocument,
  purchaseOrder: ExtractedFinancialDocument,
  customRules?: ReadonlyArray<VerifyRuleDefinition>,
): ComparisonOutcome {
  const rules = customRules && customRules.length > 0 ? customRules : DEFAULT_INVOICE_VS_PO_RULES;
  const findings: VerificationFindingDraft[] = [];
  const reviewReasons: string[] = [];

  const invCurrency = invoice.currency.value;
  const poCurrency = purchaseOrder.currency.value;

  // 1. Vendor Legal Name Match
  const vendorRule = getRule(rules, 'vendor_match');
  if (vendorRule) {
    const invVendor = invoice.vendorName.value;
    const poVendor = purchaseOrder.vendorName.value;
    const avgConf = Number(
      (((invoice.vendorName.confidence || 0) + (purchaseOrder.vendorName.confidence || 0)) / 2).toFixed(3),
    );

    if (!invVendor || !poVendor) {
      findings.push({
        ruleKey: vendorRule.key,
        fieldName: 'vendor_name',
        category: 'missing_info',
        severity: vendorRule.severity,
        requiresHumanReview: true,
        title: 'Missing vendor name on one or both documents',
        description: !invVendor && !poVendor
          ? 'Vendor name could not be extracted from either the Invoice or Purchase Order.'
          : !invVendor
            ? 'Vendor name is missing on the Invoice.'
            : 'Vendor name is missing on the Purchase Order.',
        sourceValue: invVendor,
        targetValue: poVendor,
        expectedRule: vendorRule.description,
        aiConfidence: avgConf,
        sourceReference: invoice.vendorName.sourceReference,
        targetReference: purchaseOrder.vendorName.sourceReference,
      });
    } else if (normalizeVendorName(invVendor) !== normalizeVendorName(poVendor)) {
      findings.push({
        ruleKey: vendorRule.key,
        fieldName: 'vendor_name',
        category: 'mismatch',
        severity: vendorRule.severity,
        requiresHumanReview: true,
        title: 'Vendor name mismatch between Invoice and Purchase Order',
        description: `Invoice vendor "${invVendor}" does not match Purchase Order vendor "${poVendor}".`,
        sourceValue: invVendor,
        targetValue: poVendor,
        expectedRule: vendorRule.description,
        aiConfidence: avgConf,
        sourceReference: invoice.vendorName.sourceReference,
        targetReference: purchaseOrder.vendorName.sourceReference,
      });
    } else {
      findings.push({
        ruleKey: vendorRule.key,
        fieldName: 'vendor_name',
        category: 'match',
        severity: 'info',
        requiresHumanReview: false,
        title: 'Vendor name matches',
        description: `Normalized vendor name matches across both documents ("${invVendor}").`,
        sourceValue: invVendor,
        targetValue: poVendor,
        expectedRule: vendorRule.description,
        aiConfidence: avgConf,
        sourceReference: invoice.vendorName.sourceReference,
        targetReference: purchaseOrder.vendorName.sourceReference,
      });
    }
  }

  // 2. Invoice Number Required Presence
  const invNumRule = getRule(rules, 'invoice_number_present');
  if (invNumRule) {
    const invNum = invoice.invoiceNumber.value;
    if (!invNum) {
      findings.push({
        ruleKey: invNumRule.key,
        fieldName: 'invoice_number',
        category: 'missing_info',
        severity: invNumRule.severity,
        requiresHumanReview: true,
        title: 'Missing Invoice Number',
        description: 'No invoice number was detected on the submitted invoice document.',
        sourceValue: null,
        targetValue: 'Required',
        expectedRule: invNumRule.description,
        aiConfidence: invoice.invoiceNumber.confidence,
        sourceReference: invoice.invoiceNumber.sourceReference,
        targetReference: null,
      });
    } else {
      findings.push({
        ruleKey: invNumRule.key,
        fieldName: 'invoice_number',
        category: 'match',
        severity: 'info',
        requiresHumanReview: false,
        title: 'Invoice number present',
        description: `Invoice identifier "${invNum}" is present and recorded.`,
        sourceValue: invNum,
        targetValue: 'Required',
        expectedRule: invNumRule.description,
        aiConfidence: invoice.invoiceNumber.confidence,
        sourceReference: invoice.invoiceNumber.sourceReference,
        targetReference: null,
      });
    }
  }

  // 3. PO Number Cross-Reference
  const poRefRule = getRule(rules, 'po_number_cross_reference');
  if (poRefRule) {
    const invPo = invoice.purchaseOrderNumber.value;
    const targetPo = purchaseOrder.purchaseOrderNumber.value;
    const avgConf = Number(
      (
        ((invoice.purchaseOrderNumber.confidence || 0) +
          (purchaseOrder.purchaseOrderNumber.confidence || 0)) /
        2
      ).toFixed(3),
    );

    if (!invPo || !targetPo) {
      findings.push({
        ruleKey: poRefRule.key,
        fieldName: 'purchase_order_number',
        category: 'missing_info',
        severity: poRefRule.severity,
        requiresHumanReview: true,
        title: 'Missing Purchase Order reference number',
        description: !invPo
          ? 'Invoice does not reference a Purchase Order number.'
          : 'Purchase Order document does not display a Purchase Order number.',
        sourceValue: invPo,
        targetValue: targetPo,
        expectedRule: poRefRule.description,
        aiConfidence: avgConf,
        sourceReference: invoice.purchaseOrderNumber.sourceReference,
        targetReference: purchaseOrder.purchaseOrderNumber.sourceReference,
      });
    } else if (normalizeIdentifier(invPo) !== normalizeIdentifier(targetPo)) {
      findings.push({
        ruleKey: poRefRule.key,
        fieldName: 'purchase_order_number',
        category: 'mismatch',
        severity: poRefRule.severity,
        requiresHumanReview: true,
        title: 'Purchase Order cross-reference mismatch',
        description: `Invoice references PO "${invPo}" but target Purchase Order is "${targetPo}".`,
        sourceValue: invPo,
        targetValue: targetPo,
        expectedRule: poRefRule.description,
        aiConfidence: avgConf,
        sourceReference: invoice.purchaseOrderNumber.sourceReference,
        targetReference: purchaseOrder.purchaseOrderNumber.sourceReference,
      });
    } else {
      findings.push({
        ruleKey: poRefRule.key,
        fieldName: 'purchase_order_number',
        category: 'match',
        severity: 'info',
        requiresHumanReview: false,
        title: 'Purchase Order reference matches',
        description: `Invoice references matching Purchase Order "${targetPo}".`,
        sourceValue: invPo,
        targetValue: targetPo,
        expectedRule: poRefRule.description,
        aiConfidence: avgConf,
        sourceReference: invoice.purchaseOrderNumber.sourceReference,
        targetReference: purchaseOrder.purchaseOrderNumber.sourceReference,
      });
    }
  }

  // 4. Currency Consistency
  const currencyRule = getRule(rules, 'currency_consistency');
  if (currencyRule) {
    if (!invCurrency || !poCurrency) {
      findings.push({
        ruleKey: currencyRule.key,
        fieldName: 'currency',
        category: 'missing_info',
        severity: 'medium',
        requiresHumanReview: true,
        title: 'Currency code missing on one or both documents',
        description: 'Currency could not be definitively verified on both documents.',
        sourceValue: invCurrency,
        targetValue: poCurrency,
        expectedRule: currencyRule.description,
        aiConfidence: Number(
          (((invoice.currency.confidence || 0) + (purchaseOrder.currency.confidence || 0)) / 2).toFixed(3),
        ),
        sourceReference: invoice.currency.sourceReference,
        targetReference: purchaseOrder.currency.sourceReference,
      });
    } else if (invCurrency.toUpperCase() !== poCurrency.toUpperCase()) {
      findings.push({
        ruleKey: currencyRule.key,
        fieldName: 'currency',
        category: 'mismatch',
        severity: currencyRule.severity,
        requiresHumanReview: true,
        title: 'Currency mismatch between Invoice and Purchase Order',
        description: `Invoice is billed in ${invCurrency.toUpperCase()} while Purchase Order is issued in ${poCurrency.toUpperCase()}.`,
        sourceValue: invCurrency.toUpperCase(),
        targetValue: poCurrency.toUpperCase(),
        expectedRule: currencyRule.description,
        aiConfidence: Number(
          (((invoice.currency.confidence || 0) + (purchaseOrder.currency.confidence || 0)) / 2).toFixed(3),
        ),
        sourceReference: invoice.currency.sourceReference,
        targetReference: purchaseOrder.currency.sourceReference,
      });
    } else {
      findings.push({
        ruleKey: currencyRule.key,
        fieldName: 'currency',
        category: 'match',
        severity: 'info',
        requiresHumanReview: false,
        title: 'Currency matches',
        description: `Both documents use ${invCurrency.toUpperCase()}.`,
        sourceValue: invCurrency.toUpperCase(),
        targetValue: poCurrency.toUpperCase(),
        expectedRule: currencyRule.description,
        aiConfidence: Number(
          (((invoice.currency.confidence || 0) + (purchaseOrder.currency.confidence || 0)) / 2).toFixed(3),
        ),
        sourceReference: invoice.currency.sourceReference,
        targetReference: purchaseOrder.currency.sourceReference,
      });
    }
  }

  // 5. Line Items: Quantity, Item Description & Unit Price
  const lineItemsRule = getRule(rules, 'line_items_quantity_and_description');
  if (lineItemsRule) {
    const invItems = invoice.lineItems;
    const poItems = purchaseOrder.lineItems;

    if (invItems.length === 0 || poItems.length === 0) {
      findings.push({
        ruleKey: lineItemsRule.key,
        fieldName: 'line_items',
        category: 'missing_info',
        severity: 'high',
        requiresHumanReview: true,
        title: 'Line items could not be extracted from one or both documents',
        description: `Extracted ${invItems.length} invoice line item(s) and ${poItems.length} Purchase Order line item(s). Human review is required to verify itemized quantities and descriptions.`,
        sourceValue: `${invItems.length} item(s)`,
        targetValue: `${poItems.length} item(s)`,
        expectedRule: lineItemsRule.description,
        aiConfidence: 0.4,
        sourceReference: null,
        targetReference: null,
      });
    } else {
      const matchedPoIndices = new Set<number>();

      for (const invItem of invItems) {
        // Find best matching PO line item by token similarity or positional fallback when counts equal
        let bestIdx = -1;
        let bestScore = -1;
        poItems.forEach((poItem, idx) => {
          if (matchedPoIndices.has(idx)) return;
          const score = tokenJaccardSimilarity(invItem.description, poItem.description);
          if (score > bestScore) {
            bestScore = score;
            bestIdx = idx;
          }
        });

        // If similarity is very low but same line count & same position is unmatched, compare positionally and flag description mismatch
        const positionalIdx = invItem.lineNumber - 1;
        if (
          bestScore < 0.35 &&
          invItems.length === poItems.length &&
          positionalIdx >= 0 &&
          positionalIdx < poItems.length &&
          !matchedPoIndices.has(positionalIdx)
        ) {
          bestIdx = positionalIdx;
          bestScore = tokenJaccardSimilarity(
            invItem.description,
            poItems[positionalIdx].description,
          );
        }

        if (bestIdx === -1 || (bestScore < 0.25 && invItems.length !== poItems.length)) {
          findings.push({
            ruleKey: lineItemsRule.key,
            fieldName: `line_item_${invItem.lineNumber}`,
            category: 'inconsistency',
            severity: 'high',
            requiresHumanReview: true,
            title: `Unmatched Invoice line item: "${invItem.description}"`,
            description: `Invoice line #${invItem.lineNumber} ("${invItem.description}", qty ${invItem.quantity ?? 'n/a'}) does not correspond to any authorized Purchase Order line item.`,
            sourceValue: `${invItem.description} (Qty: ${invItem.quantity ?? 'n/a'}, Total: ${formatMoney(invItem.lineTotal, invCurrency) ?? 'n/a'})`,
            targetValue: 'Not found on Purchase Order',
            expectedRule: lineItemsRule.description,
            aiConfidence: invItem.confidence,
            sourceReference: invItem.sourceReference,
            targetReference: null,
          });
          continue;
        }

        matchedPoIndices.add(bestIdx);
        const poItem: ExtractedLineItem = poItems[bestIdx];
        const pairConf = Number((((invItem.confidence || 0) + (poItem.confidence || 0)) / 2).toFixed(3));
        let itemHasIssue = false;

        // Description check
        if (bestScore < 0.6) {
          itemHasIssue = true;
          findings.push({
            ruleKey: lineItemsRule.key,
            fieldName: `line_item_${invItem.lineNumber}_description`,
            category: 'mismatch',
            severity: 'high',
            requiresHumanReview: true,
            title: `Item description mismatch on line #${invItem.lineNumber}`,
            description: `Invoice item "${invItem.description}" differs materially from Purchase Order item "${poItem.description}".`,
            sourceValue: invItem.description,
            targetValue: poItem.description,
            expectedRule: lineItemsRule.description,
            aiConfidence: pairConf,
            sourceReference: invItem.sourceReference,
            targetReference: poItem.sourceReference,
          });
        }

        // Quantity check (exact match required for quantities)
        if (invItem.quantity === null || poItem.quantity === null) {
          itemHasIssue = true;
          findings.push({
            ruleKey: lineItemsRule.key,
            fieldName: `line_item_${invItem.lineNumber}_quantity`,
            category: 'missing_info',
            severity: 'high',
            requiresHumanReview: true,
            title: `Missing quantity for "${invItem.description}"`,
            description: 'Quantity could not be verified on both documents for this line item.',
            sourceValue: invItem.quantity !== null ? String(invItem.quantity) : null,
            targetValue: poItem.quantity !== null ? String(poItem.quantity) : null,
            expectedRule: lineItemsRule.description,
            aiConfidence: pairConf,
            sourceReference: invItem.sourceReference,
            targetReference: poItem.sourceReference,
          });
        } else if (Math.abs(invItem.quantity - poItem.quantity) > 0.0001) {
          itemHasIssue = true;
          findings.push({
            ruleKey: lineItemsRule.key,
            fieldName: `line_item_${invItem.lineNumber}_quantity`,
            category: 'mismatch',
            severity: 'critical',
            requiresHumanReview: true,
            title: `Quantity discrepancy for "${invItem.description}"`,
            description: `Invoice bills quantity ${invItem.quantity} while Purchase Order authorized quantity ${poItem.quantity}.`,
            sourceValue: String(invItem.quantity),
            targetValue: String(poItem.quantity),
            expectedRule: lineItemsRule.description,
            aiConfidence: pairConf,
            sourceReference: invItem.sourceReference,
            targetReference: poItem.sourceReference,
          });
        }

        // Unit price check
        if (invItem.unitPrice !== null && poItem.unitPrice !== null) {
          const tol = withinTolerance(
            invItem.unitPrice,
            poItem.unitPrice,
            lineItemsRule.toleranceAbsolute ?? 0.05,
            lineItemsRule.tolerancePercent ?? 0.5,
          );
          if (!tol.ok) {
            itemHasIssue = true;
            findings.push({
              ruleKey: lineItemsRule.key,
              fieldName: `line_item_${invItem.lineNumber}_unit_price`,
              category: 'mismatch',
              severity: 'high',
              requiresHumanReview: true,
              title: `Unit price discrepancy for "${invItem.description}"`,
              description: `Invoice unit price (${formatMoney(invItem.unitPrice, invCurrency)}) differs from Purchase Order unit price (${formatMoney(poItem.unitPrice, poCurrency)}) by ${formatMoney(tol.diff, invCurrency)}.`,
              sourceValue: formatMoney(invItem.unitPrice, invCurrency),
              targetValue: formatMoney(poItem.unitPrice, poCurrency),
              expectedRule: lineItemsRule.description,
              aiConfidence: pairConf,
              sourceReference: invItem.sourceReference,
              targetReference: poItem.sourceReference,
            });
          }
        }

        if (!itemHasIssue) {
          findings.push({
            ruleKey: lineItemsRule.key,
            fieldName: `line_item_${invItem.lineNumber}`,
            category: 'match',
            severity: 'info',
            requiresHumanReview: false,
            title: `Line #${invItem.lineNumber} reconciled ("${invItem.description}")`,
            description: `Description, quantity (${invItem.quantity}), and unit price (${formatMoney(invItem.unitPrice, invCurrency) ?? 'n/a'}) match the Purchase Order.`,
            sourceValue: `${invItem.description} × ${invItem.quantity}`,
            targetValue: `${poItem.description} × ${poItem.quantity}`,
            expectedRule: lineItemsRule.description,
            aiConfidence: pairConf,
            sourceReference: invItem.sourceReference,
            targetReference: poItem.sourceReference,
          });
        }
      }

      // Flag any PO line items absent from the Invoice
      poItems.forEach((poItem, idx) => {
        if (!matchedPoIndices.has(idx)) {
          findings.push({
            ruleKey: lineItemsRule.key,
            fieldName: `po_line_item_${poItem.lineNumber}_unbilled`,
            category: 'inconsistency',
            severity: 'medium',
            requiresHumanReview: true,
            title: `Purchase Order item omitted from Invoice: "${poItem.description}"`,
            description: `Purchase Order line #${poItem.lineNumber} ("${poItem.description}", qty ${poItem.quantity ?? 'n/a'}) does not appear on this Invoice (verify if partial shipment).`,
            sourceValue: 'Omitted on Invoice',
            targetValue: `${poItem.description} (Qty: ${poItem.quantity ?? 'n/a'})`,
            expectedRule: lineItemsRule.description,
            aiConfidence: poItem.confidence,
            sourceReference: null,
            targetReference: poItem.sourceReference,
          });
        }
      });
    }
  }

  // 6. Tax Amount Reconciliation
  const taxRule = getRule(rules, 'tax_amount_match');
  if (taxRule) {
    const invTax = invoice.taxAmount.value;
    const poTax = purchaseOrder.taxAmount.value;
    const avgConf = Number(
      (((invoice.taxAmount.confidence || 0) + (purchaseOrder.taxAmount.confidence || 0)) / 2).toFixed(3),
    );

    if (invTax === null || poTax === null) {
      findings.push({
        ruleKey: taxRule.key,
        fieldName: 'tax_amount',
        category: 'missing_info',
        severity: 'medium',
        requiresHumanReview: true,
        title: 'Tax amount missing on one or both documents',
        description: 'Tax amount could not be reconciled because it is missing on at least one document.',
        sourceValue: formatMoney(invTax, invCurrency),
        targetValue: formatMoney(poTax, poCurrency),
        expectedRule: taxRule.description,
        aiConfidence: avgConf,
        sourceReference: invoice.taxAmount.sourceReference,
        targetReference: purchaseOrder.taxAmount.sourceReference,
      });
    } else {
      const tol = withinTolerance(
        invTax,
        poTax,
        taxRule.toleranceAbsolute ?? 0.05,
        taxRule.tolerancePercent ?? 0.5,
      );
      if (!tol.ok) {
        findings.push({
          ruleKey: taxRule.key,
          fieldName: 'tax_amount',
          category: 'mismatch',
          severity: taxRule.severity,
          requiresHumanReview: true,
          title: 'Tax amount discrepancy',
          description: `Invoice tax (${formatMoney(invTax, invCurrency)}) differs from Purchase Order tax (${formatMoney(poTax, poCurrency)}) by ${formatMoney(tol.diff, invCurrency)} (${tol.pctDiff.toFixed(2)}%).`,
          sourceValue: formatMoney(invTax, invCurrency),
          targetValue: formatMoney(poTax, poCurrency),
          expectedRule: taxRule.description,
          aiConfidence: avgConf,
          sourceReference: invoice.taxAmount.sourceReference,
          targetReference: purchaseOrder.taxAmount.sourceReference,
        });
      } else {
        findings.push({
          ruleKey: taxRule.key,
          fieldName: 'tax_amount',
          category: 'match',
          severity: 'info',
          requiresHumanReview: false,
          title: 'Tax amount reconciled',
          description: `Tax amount matches within policy tolerance (${formatMoney(invTax, invCurrency)}).`,
          sourceValue: formatMoney(invTax, invCurrency),
          targetValue: formatMoney(poTax, poCurrency),
          expectedRule: taxRule.description,
          aiConfidence: avgConf,
          sourceReference: invoice.taxAmount.sourceReference,
          targetReference: purchaseOrder.taxAmount.sourceReference,
        });
      }
    }
  }

  // 7. Total Amount Reconciliation + High-Value Sign-Off Gate
  const totalRule = getRule(rules, 'total_amount_match');
  if (totalRule) {
    const invTotal = invoice.totalAmount.value;
    const poTotal = purchaseOrder.totalAmount.value;
    const avgConf = Number(
      (((invoice.totalAmount.confidence || 0) + (purchaseOrder.totalAmount.confidence || 0)) / 2).toFixed(3),
    );

    if (invTotal === null || poTotal === null) {
      findings.push({
        ruleKey: totalRule.key,
        fieldName: 'total_amount',
        category: 'missing_info',
        severity: 'critical',
        requiresHumanReview: true,
        title: 'Total amount missing on one or both documents',
        description: 'Cannot verify financial authorization because grand total is missing on at least one document.',
        sourceValue: formatMoney(invTotal, invCurrency),
        targetValue: formatMoney(poTotal, poCurrency),
        expectedRule: totalRule.description,
        aiConfidence: avgConf,
        sourceReference: invoice.totalAmount.sourceReference,
        targetReference: purchaseOrder.totalAmount.sourceReference,
      });
    } else {
      const tol = withinTolerance(
        invTotal,
        poTotal,
        totalRule.toleranceAbsolute ?? 0.05,
        totalRule.tolerancePercent ?? 0.5,
      );
      if (!tol.ok) {
        findings.push({
          ruleKey: totalRule.key,
          fieldName: 'total_amount',
          category: 'mismatch',
          severity: 'critical',
          requiresHumanReview: true,
          title: 'Total amount discrepancy',
          description: `Invoice total (${formatMoney(invTotal, invCurrency)}) differs from Purchase Order total (${formatMoney(poTotal, poCurrency)}) by ${formatMoney(tol.diff, invCurrency)} (${tol.pctDiff.toFixed(2)}%).`,
          sourceValue: formatMoney(invTotal, invCurrency),
          targetValue: formatMoney(poTotal, poCurrency),
          expectedRule: totalRule.description,
          aiConfidence: avgConf,
          sourceReference: invoice.totalAmount.sourceReference,
          targetReference: purchaseOrder.totalAmount.sourceReference,
        });
      } else {
        findings.push({
          ruleKey: totalRule.key,
          fieldName: 'total_amount',
          category: 'match',
          severity: 'info',
          requiresHumanReview: false,
          title: 'Total amount reconciled',
          description: `Invoice total (${formatMoney(invTotal, invCurrency)}) matches Purchase Order total within tolerance.`,
          sourceValue: formatMoney(invTotal, invCurrency),
          targetValue: formatMoney(poTotal, poCurrency),
          expectedRule: totalRule.description,
          aiConfidence: avgConf,
          sourceReference: invoice.totalAmount.sourceReference,
          targetReference: purchaseOrder.totalAmount.sourceReference,
        });
      }

      const highValueThreshold = totalRule.highValueThreshold ?? 10_000;
      if (Math.max(invTotal, poTotal) >= highValueThreshold) {
        reviewReasons.push(
          `High-value financial threshold reached (${formatMoney(Math.max(invTotal, poTotal), invCurrency)} >= ${formatMoney(highValueThreshold, invCurrency)}).`,
        );
      }
    }
  }

  // 8. Internal Arithmetic Integrity (both documents independently)
  const arithRule = getRule(rules, 'arithmetic_consistency');
  if (arithRule) {
    const tolAbs = arithRule.toleranceAbsolute ?? 0.05;
    const docsToCheck: Array<{ label: string; doc: ExtractedFinancialDocument; isSource: boolean }> = [
      { label: 'Invoice', doc: invoice, isSource: true },
      { label: 'Purchase Order', doc: purchaseOrder, isSource: false },
    ];

    for (const { label, doc, isSource } of docsToCheck) {
      const cur = doc.currency.value;
      // Check line item qty * unitPrice == lineTotal
      for (const item of doc.lineItems) {
        if (item.quantity !== null && item.unitPrice !== null && item.lineTotal !== null) {
          const expectedLineTotal = Number((item.quantity * item.unitPrice).toFixed(2));
          if (Math.abs(expectedLineTotal - item.lineTotal) > tolAbs) {
            findings.push({
              ruleKey: arithRule.key,
              fieldName: `${doc.documentRole}_line_${item.lineNumber}_arithmetic`,
              category: 'arithmetic',
              severity: 'critical',
              requiresHumanReview: true,
              title: `${label} line #${item.lineNumber} multiplication error`,
              description: `${label} line "${item.description}" states ${item.quantity} × ${formatMoney(item.unitPrice, cur)} = ${formatMoney(expectedLineTotal, cur)}, but prints ${formatMoney(item.lineTotal, cur)}.`,
              sourceValue: isSource ? formatMoney(item.lineTotal, cur) : null,
              targetValue: isSource ? formatMoney(expectedLineTotal, cur) : formatMoney(item.lineTotal, cur),
              expectedRule: arithRule.description,
              aiConfidence: item.confidence,
              sourceReference: isSource ? item.sourceReference : null,
              targetReference: isSource ? null : item.sourceReference,
            });
          }
        }
      }

      // Check sum(lineTotals) == subtotal
      const lineTotals = doc.lineItems
        .map((i) => i.lineTotal)
        .filter((v): v is number => v !== null && Number.isFinite(v));
      if (lineTotals.length > 0 && lineTotals.length === doc.lineItems.length && doc.subtotalAmount.value !== null) {
        const computedSub = Number(lineTotals.reduce((a, b) => a + b, 0).toFixed(2));
        if (Math.abs(computedSub - doc.subtotalAmount.value) > tolAbs) {
          findings.push({
            ruleKey: arithRule.key,
            fieldName: `${doc.documentRole}_subtotal_arithmetic`,
            category: 'arithmetic',
            severity: 'critical',
            requiresHumanReview: true,
            title: `${label} subtotal does not equal sum of line items`,
            description: `${label} line items sum to ${formatMoney(computedSub, cur)}, but stated subtotal is ${formatMoney(doc.subtotalAmount.value, cur)}.`,
            sourceValue: isSource ? formatMoney(doc.subtotalAmount.value, cur) : null,
            targetValue: formatMoney(computedSub, cur),
            expectedRule: arithRule.description,
            aiConfidence: doc.subtotalAmount.confidence,
            sourceReference: isSource ? doc.subtotalAmount.sourceReference : null,
            targetReference: isSource ? null : doc.subtotalAmount.sourceReference,
          });
        }
      }

      // Check subtotal + tax == total
      if (
        doc.subtotalAmount.value !== null &&
        doc.taxAmount.value !== null &&
        doc.totalAmount.value !== null
      ) {
        const expectedTotal = Number((doc.subtotalAmount.value + doc.taxAmount.value).toFixed(2));
        if (Math.abs(expectedTotal - doc.totalAmount.value) > tolAbs) {
          findings.push({
            ruleKey: arithRule.key,
            fieldName: `${doc.documentRole}_total_arithmetic`,
            category: 'arithmetic',
            severity: 'critical',
            requiresHumanReview: true,
            title: `${label} subtotal + tax does not equal grand total`,
            description: `${label} subtotal (${formatMoney(doc.subtotalAmount.value, cur)}) + tax (${formatMoney(doc.taxAmount.value, cur)}) = ${formatMoney(expectedTotal, cur)}, but stated total is ${formatMoney(doc.totalAmount.value, cur)}.`,
            sourceValue: isSource ? formatMoney(doc.totalAmount.value, cur) : null,
            targetValue: formatMoney(expectedTotal, cur),
            expectedRule: arithRule.description,
            aiConfidence: doc.totalAmount.confidence,
            sourceReference: isSource ? doc.totalAmount.sourceReference : null,
            targetReference: isSource ? null : doc.totalAmount.sourceReference,
          });
        }
      }
    }
  }

  // 9. AI Extraction Confidence Governance Gate
  //    AI confidence is advisory ONLY and never proves correctness; uncertain fields MUST go to human review.
  const confidenceRule = getRule(rules, 'ai_confidence_gate');
  const minConf = confidenceRule?.minConfidence ?? 0.85;
  const criticalFields: Array<{
    label: string;
    fieldKey: string;
    docLabel: string;
    isSource: boolean;
    value: string | number | null;
    confidence: number;
    ref: ExtractedFinancialDocument['vendorName']['sourceReference'];
  }> = [
    {
      label: 'Invoice Vendor',
      fieldKey: 'invoice_vendor_confidence',
      docLabel: 'Invoice',
      isSource: true,
      value: invoice.vendorName.value,
      confidence: invoice.vendorName.confidence,
      ref: invoice.vendorName.sourceReference,
    },
    {
      label: 'Invoice Total',
      fieldKey: 'invoice_total_confidence',
      docLabel: 'Invoice',
      isSource: true,
      value: invoice.totalAmount.value,
      confidence: invoice.totalAmount.confidence,
      ref: invoice.totalAmount.sourceReference,
    },
    {
      label: 'Invoice Tax',
      fieldKey: 'invoice_tax_confidence',
      docLabel: 'Invoice',
      isSource: true,
      value: invoice.taxAmount.value,
      confidence: invoice.taxAmount.confidence,
      ref: invoice.taxAmount.sourceReference,
    },
    {
      label: 'PO Vendor',
      fieldKey: 'po_vendor_confidence',
      docLabel: 'Purchase Order',
      isSource: false,
      value: purchaseOrder.vendorName.value,
      confidence: purchaseOrder.vendorName.confidence,
      ref: purchaseOrder.vendorName.sourceReference,
    },
    {
      label: 'PO Total',
      fieldKey: 'po_total_confidence',
      docLabel: 'Purchase Order',
      isSource: false,
      value: purchaseOrder.totalAmount.value,
      confidence: purchaseOrder.totalAmount.confidence,
      ref: purchaseOrder.totalAmount.sourceReference,
    },
  ];

  if (confidenceRule) {
    for (const item of criticalFields) {
      if (item.value !== null && item.confidence < minConf) {
        findings.push({
          ruleKey: confidenceRule.key,
          fieldName: item.fieldKey,
          category: 'low_confidence',
          severity: 'medium',
          requiresHumanReview: true,
          title: `Uncertain extraction confidence on ${item.label} (${Math.round(item.confidence * 100)}%)`,
          description: `Advisory extraction confidence for ${item.label} ("${item.value}") is ${Math.round(item.confidence * 100)}%, below the ${Math.round(minConf * 100)}% threshold. Human verification against the source document is required.`,
          sourceValue: item.isSource ? String(item.value) : null,
          targetValue: item.isSource ? null : String(item.value),
          expectedRule: confidenceRule.description,
          aiConfidence: item.confidence,
          sourceReference: item.isSource ? item.ref : null,
          targetReference: item.isSource ? null : item.ref,
        });
      }
    }
  }

  // Aggregate counts & governance disposition
  const counts: VerifyFindingCounts = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    matches: 0,
    openForReview: 0,
  };

  for (const f of findings) {
    if (f.category === 'match') {
      counts.matches += 1;
    } else {
      if (f.severity === 'critical') counts.critical += 1;
      else if (f.severity === 'high') counts.high += 1;
      else if (f.severity === 'medium') counts.medium += 1;
      else if (f.severity === 'low') counts.low += 1;
      if (f.requiresHumanReview) counts.openForReview += 1;
    }
  }

  if (counts.critical > 0 || counts.high > 0) {
    reviewReasons.unshift(
      `${counts.critical} critical and ${counts.high} high-impact discrepancy finding(s) require human adjudication.`,
    );
  } else if (counts.openForReview > 0) {
    reviewReasons.unshift(
      `${counts.openForReview} uncertain or warning finding(s) require human confirmation.`,
    );
  }

  const requiresHumanReview = counts.openForReview > 0 || reviewReasons.length > 0;
  const overallResult: VerifyOverallResult =
    counts.critical > 0 || counts.high > 0
      ? 'discrepancies_found'
      : counts.medium > 0 || counts.low > 0
        ? 'passed_with_warnings'
        : 'passed';

  const confSamples = criticalFields
    .filter((f) => f.value !== null)
    .map((f) => f.confidence);
  const aiConfidenceSummary =
    confSamples.length > 0
      ? Number((confSamples.reduce((a, b) => a + b, 0) / confSamples.length).toFixed(3))
      : 0;

  return {
    findings,
    overallResult,
    requiresHumanReview,
    reviewReason: reviewReasons.length > 0 ? reviewReasons.join(' ') : null,
    aiConfidenceSummary,
    findingCounts: counts,
  };
}
