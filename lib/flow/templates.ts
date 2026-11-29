/**
 * Built-in Slate Flow Workflow Templates.
 *
 * Flagship Template:
 * `document_verify_approval_process`
 *   1. Trigger: Document Uploaded
 *   2. Action: Vault Document Ingestion Check
 *   3. Action: Verify Invoice vs. Purchase Order (Slate Verify)
 *   4. Condition: Requires Human Governance Sign-Off?
 *   5. Approval Gate: Finance / AP Controller Approval (`verify.decide`)
 *   6a. [approved] Action: Process Approved Document & Record AP Task
 *   6b. [rejected] Action: Escalate Rejected Document
 */

import type { FlowTemplateDefinition } from './types';

export const FLAGSHIP_DOCUMENT_WORKFLOW_KEY = 'document_verify_approval_process';

export const BUILTIN_FLOW_TEMPLATES: ReadonlyArray<FlowTemplateDefinition> = [
  {
    key: FLAGSHIP_DOCUMENT_WORKFLOW_KEY,
    name: 'Document Upload -> Verify -> Approval -> Process',
    description:
      'End-to-end governed document processing pipeline: ingests an uploaded invoice and PO from Slate Vault, runs Slate Verify reconciliation, pauses at an authorized human Approval Gate, and executes post-approval AP processing strictly after sign-off.',
    category: 'document_processing',
    featured: true,
    samplePayloadHint: {
      sourceDocumentTitle: 'Vendor Invoice #INV-2026-4410',
      targetDocumentTitle: 'Purchase Order #PO-2026-882',
      referenceCode: 'INV-2026-4410',
      requireApprovalAlways: true,
    },
    graph: {
      schemaVersion: 1,
      nodes: [
        {
          id: 'trigger_doc_upload',
          type: 'trigger',
          label: 'Document Uploaded',
          description: 'Starts when an invoice and PO pair are submitted from Slate Vault.',
          position: { x: 40, y: 160 },
          config: {
            triggerKind: 'document_uploaded_trigger',
            description: 'Triggered upon Vault document ingestion or manual AP dispatch.',
          },
        },
        {
          id: 'action_vault_check',
          type: 'action',
          label: 'Vault Ingestion Check',
          description: 'Confirms both documents belong to the active workspace and are indexed.',
          position: { x: 280, y: 160 },
          config: {
            actionKind: 'vault_ingest_check',
            maxAttempts: 3,
            retryDelayMs: 50,
          },
        },
        {
          id: 'action_verify_docs',
          type: 'action',
          label: 'Verify Invoice vs. PO',
          description: 'Runs deterministic + AI cross-document verification via Slate Verify.',
          position: { x: 520, y: 160 },
          config: {
            actionKind: 'verify_invoice_vs_po',
            maxAttempts: 3,
            retryDelayMs: 50,
          },
        },
        {
          id: 'cond_needs_review',
          type: 'condition',
          label: 'Governance Check',
          description: 'Routes discrepancies or controlled invoices into the human Approval Gate.',
          position: { x: 760, y: 160 },
          config: {
            fieldPath: 'verify.requiresHumanReview',
            operator: 'is_true',
          },
        },
        {
          id: 'approval_finance_gate',
          type: 'approval',
          label: 'Finance Approval Gate',
          description: 'Pauses workflow until an authorized reviewer approves or rejects.',
          position: { x: 1000, y: 90 },
          config: {
            title: 'Approve Verified Document: {{trigger.sourceDocumentTitle}}',
            summaryTemplate:
              'Verification result: {{verify.overallResult}}. Findings flagged for review: {{verify.openForReviewCount}}. Authorize post-approval processing or reject to escalate.',
            requiredPermission: 'verify.decide',
          },
        },
        {
          id: 'action_process_approved',
          type: 'action',
          label: 'Process Approved Document',
          description: 'Executes authorized AP ledger handoff & task creation ONLY after approval.',
          position: { x: 1260, y: 40 },
          config: {
            actionKind: 'process_approved_document',
            disposition: 'approved_for_payment',
            requiresPriorApproval: true,
            maxAttempts: 3,
            retryDelayMs: 50,
          },
        },
        {
          id: 'action_escalate_rejected',
          type: 'action',
          label: 'Escalate Rejected Document',
          description: 'Logs rejection disposition and opens a high-priority dispute task.',
          position: { x: 1260, y: 220 },
          config: {
            actionKind: 'escalate_rejected_document',
            disposition: 'escalated_rejected',
            maxAttempts: 2,
            retryDelayMs: 50,
          },
        },
      ],
      edges: [
        {
          id: 'e1',
          source: 'trigger_doc_upload',
          target: 'action_vault_check',
          conditionHandle: 'default',
        },
        {
          id: 'e2',
          source: 'action_vault_check',
          target: 'action_verify_docs',
          conditionHandle: 'default',
        },
        {
          id: 'e3',
          source: 'action_verify_docs',
          target: 'cond_needs_review',
          conditionHandle: 'default',
        },
        {
          id: 'e4',
          source: 'cond_needs_review',
          target: 'approval_finance_gate',
          conditionHandle: 'true',
          label: 'Review required',
        },
        {
          id: 'e5',
          source: 'cond_needs_review',
          target: 'approval_finance_gate',
          conditionHandle: 'false',
          label: 'Mandatory sign-off',
        },
        {
          id: 'e6',
          source: 'approval_finance_gate',
          target: 'action_process_approved',
          conditionHandle: 'approved',
          label: 'Approved',
        },
        {
          id: 'e7',
          source: 'approval_finance_gate',
          target: 'action_escalate_rejected',
          conditionHandle: 'rejected',
          label: 'Rejected',
        },
      ],
    },
  },
  {
    key: 'signal_alert_triage_flow',
    name: 'Signal Alert Analysis & Governed Triage',
    description:
      'Runs the Monitoring Agent to analyze active Slate Signal alerts, routes critical items through human approval, and logs an operational follow-up task.',
    category: 'monitoring',
    featured: false,
    samplePayloadHint: {
      goal: 'Assess open critical alerts and recommend immediate operational containment.',
      severity: 'critical',
    },
    graph: {
      schemaVersion: 1,
      nodes: [
        {
          id: 'trigger_manual',
          type: 'trigger',
          label: 'Manual Signal Sweep',
          position: { x: 40, y: 140 },
          config: { triggerKind: 'manual_trigger' },
        },
        {
          id: 'action_monitoring_agent',
          type: 'action',
          label: 'Run Monitoring Agent',
          position: { x: 300, y: 140 },
          config: {
            actionKind: 'run_ai_agent',
            agentKey: 'monitoring_agent',
            agentGoalTemplate:
              'Inspect active priority alerts and evaluate operational risk: {{trigger.goal}}',
            maxAttempts: 2,
          },
        },
        {
          id: 'approval_ops_lead',
          type: 'approval',
          label: 'Ops Lead Sign-Off',
          position: { x: 580, y: 140 },
          config: {
            title: 'Approve Signal Escalation Action',
            summaryTemplate:
              'Monitoring Agent completed assessment. Confirm whether to dispatch a high-priority operations task.',
            requiredPermission: 'verify.decide',
          },
        },
        {
          id: 'action_create_ops_task',
          type: 'action',
          label: 'Create Remediation Task',
          position: { x: 860, y: 140 },
          config: {
            actionKind: 'create_workspace_task',
            taskTitleTemplate: 'Remediate priority signal finding ({{trigger.severity}})',
            taskPriority: 'high',
            requiresPriorApproval: true,
            maxAttempts: 3,
          },
        },
      ],
      edges: [
        { id: 's1', source: 'trigger_manual', target: 'action_monitoring_agent', conditionHandle: 'default' },
        { id: 's2', source: 'action_monitoring_agent', target: 'approval_ops_lead', conditionHandle: 'default' },
        {
          id: 's3',
          source: 'approval_ops_lead',
          target: 'action_create_ops_task',
          conditionHandle: 'approved',
          label: 'Approved',
        },
      ],
    },
  },
  {
    key: 'weekly_executive_briefing_flow',
    name: 'Executive Reporting & Briefing Approval',
    description:
      'Invokes the Reporting Agent to synthesize workspace KPIs and verification posture, then requires leadership approval before creating the briefing publication task.',
    category: 'reporting',
    featured: false,
    samplePayloadHint: {
      goal: 'Compile weekly executive operations and compliance summary.',
    },
    graph: {
      schemaVersion: 1,
      nodes: [
        {
          id: 'trigger_briefing',
          type: 'trigger',
          label: 'Executive Briefing Trigger',
          position: { x: 40, y: 140 },
          config: { triggerKind: 'manual_trigger' },
        },
        {
          id: 'action_reporting_agent',
          type: 'action',
          label: 'Run Reporting Agent',
          position: { x: 300, y: 140 },
          config: {
            actionKind: 'run_ai_agent',
            agentKey: 'reporting_agent',
            agentGoalTemplate: '{{trigger.goal}}',
            maxAttempts: 2,
          },
        },
        {
          id: 'approval_briefing_gate',
          type: 'approval',
          label: 'Executive Sign-Off Gate',
          position: { x: 580, y: 140 },
          config: {
            title: 'Approve Executive Briefing Publication',
            summaryTemplate: 'Review the Reporting Agent synthesis before publishing to Slate Pulse.',
            requiredPermission: 'verify.decide',
          },
        },
        {
          id: 'action_record_briefing_task',
          type: 'action',
          label: 'Log Approved Briefing Distribution',
          position: { x: 860, y: 140 },
          config: {
            actionKind: 'create_workspace_task',
            taskTitleTemplate: 'Distribute approved executive briefing digest',
            taskPriority: 'medium',
            requiresPriorApproval: true,
            maxAttempts: 3,
          },
        },
      ],
      edges: [
        { id: 'r1', source: 'trigger_briefing', target: 'action_reporting_agent', conditionHandle: 'default' },
        { id: 'r2', source: 'action_reporting_agent', target: 'approval_briefing_gate', conditionHandle: 'default' },
        {
          id: 'r3',
          source: 'approval_briefing_gate',
          target: 'action_record_briefing_task',
          conditionHandle: 'approved',
          label: 'Approved',
        },
      ],
    },
  },
];

export function getFlowTemplateByKey(key: string): FlowTemplateDefinition | undefined {
  return BUILTIN_FLOW_TEMPLATES.find((t) => t.key === key);
}
