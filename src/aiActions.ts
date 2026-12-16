// Assistente de IA — validação contra os dados reais e execução (v8.11.0).
// ---------------------------------------------------------------------------
// A IA só propõe (aiLogic.ts). Aqui a proposta é conferida contra os
// dados reais do aparelho (cliente/rota existem? nome ambíguo? saldo?) e,
// SOMENTE depois do toque de confirmação do usuário, executada pelas
// MESMAS regras das telas:
// - Venda: igual a Sales.tsx (excedente vira crédito, crédito antigo
//   abate FIFO, abatimento vira recebimento "Crédito" no histórico).
// - Recebimento: igual a Finance.tsx no modo "saldo" (crédito abate
//   primeiro, dinheiro distribui FIFO, excedente vira crédito).
// - Cliente: igual a Clients.tsx (renomear propaga clientName).
// - Rota/visita: igual a Routes.tsx.
// As funções trabalham sobre um retrato (snapshot) das listas e devolvem
// as listas novas + operações de sincronização; quem grava é a tela
// (Assistant.tsx), com writeStorage/enqueue como as outras telas.
// Nenhuma ação apaga registro, mexe em plano/cobrança ou envia WhatsApp.

import {
  addCredit,
  applyCreditToSales,
  cents,
  clientCreditTotal,
  createReceivedCalculator,
  fromCents,
  money,
  roundMoney,
  type Credit,
  type Route,
  type SyncEntity,
  type SyncOperationKind,
} from './nexoraData';
import {
  isAiReadOnly,
  resolveByName,
  validateAiProposal,
  type AiProposal,
} from './aiLogic';

export type AiClient = {
  id: string;
  name: string;
  document?: string;
  phone?: string;
  address?: string;
  city?: string;
  locality?: string;
  neighborhood?: string;
  notes?: string;
  createdAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
};

export type AiSale = {
  id: string;
  clientId: string;
  clientName: string;
  productId?: string;
  description: string;
  quantity: number;
  unitPrice: number;
  total: number;
  received: number;
  balance: number;
  paymentMethod: string;
  status: string;
  createdAt: string;
  updatedAt?: string;
  [key: string]: unknown;
};

export type AiReceipt = {
  id: string;
  clientId: string;
  clientName: string;
  amount: number;
  method: string;
  mode: string;
  allocations: { saleId: string; description: string; amount: number }[];
  createdAt: string;
  updatedAt?: string;
  creditGenerated?: number;
  [key: string]: unknown;
};

export type AiData = {
  clients: AiClient[];
  sales: AiSale[];
  receipts: AiReceipt[];
  credits: Credit[];
  routes: Route[];
};

export type AiSyncOp = {
  entity: SyncEntity;
  operation: SyncOperationKind;
  entityId: string;
  label: string;
};

export type AiPrepared =
  | {
      ok: true;
      proposal: AiProposal;
      readOnly: boolean;
      /** Título do cartão de confirmação (ou da resposta, se leitura). */
      title: string;
      /** Linhas claras para conferir antes de confirmar. */
      lines: string[];
      /** Resposta pronta das consultas de leitura (dados reais). */
      answer?: string;
    }
  | { ok: false; error: string };

export type AiExecuted = {
  data: AiData;
  message: string;
  syncOps: AiSyncOp[];
  /** Chaves de armazenamento alteradas (a tela grava só essas). */
  changedKeys: string[];
};

function clientDebt(data: AiData, clientId: string): number {
  const totalCents = data.sales
    .filter((s) => s.clientId === clientId && s.status !== 'Cancelada')
    .reduce((sum, s) => sum + Math.max(0, cents(Number(s.balance || 0))), 0);
  return fromCents(totalCents);
}

type ClientResolution =
  | { ok: true; client: AiClient }
  | { ok: false; error: string };

function resolveClient(
  data: AiData,
  clientId: unknown,
  clientName: unknown
): ClientResolution {
  const id = typeof clientId === 'string' ? clientId : '';
  if (id) {
    const found = data.clients.find((c) => c.id === id);
    if (found) return { ok: true, client: found };
    // Id que não existe neste aparelho: cai para o nome, se houver.
    if (!clientName) {
      return {
        ok: false,
        error: 'Não encontrei esse cliente nos seus cadastros. Confira o nome e tente de novo.',
      };
    }
  }
  const name = typeof clientName === 'string' ? clientName : '';
  const resolved = resolveByName(data.clients, name);
  if (resolved.ok) return { ok: true, client: resolved.item };
  if (resolved.reason === 'ambiguous') {
    const names = resolved.candidates.map((c) => c.name).join(', ');
    return {
      ok: false,
      error: `Encontrei mais de um cliente parecido: ${names}. Diga o nome completo de quem é.`,
    };
  }
  return {
    ok: false,
    error: `Não encontrei cliente chamado "${name}". Cadastre o cliente primeiro ou confira o nome.`,
  };
}

function resolveRoute(
  data: AiData,
  routeId: unknown,
  routeName: unknown
): { ok: true; route: Route } | { ok: false; error: string } {
  const id = typeof routeId === 'string' ? routeId : '';
  if (id) {
    const found = data.routes.find((r) => r.id === id);
    if (found) return { ok: true, route: found };
    if (!routeName) {
      return { ok: false, error: 'Não encontrei essa rota. Confira o nome e tente de novo.' };
    }
  }
  const name = typeof routeName === 'string' ? routeName : '';
  const resolved = resolveByName(data.routes, name);
  if (resolved.ok) return { ok: true, route: resolved.item };
  if (resolved.reason === 'ambiguous') {
    const names = resolved.candidates.map((r) => r.name).join(', ');
    return {
      ok: false,
      error: `Encontrei mais de uma rota parecida: ${names}. Diga o nome completo da rota.`,
    };
  }
  return { ok: false, error: `Não encontrei a rota "${name}".` };
}

function formatDateOnly(date: string): string {
  const [y, m, d] = date.split('-');
  return y && m && d ? `${d}/${m}/${y}` : date;
}

/**
 * Confere a proposta contra os dados reais e monta o cartão de
 * confirmação (ou a resposta, nas consultas). Não altera nada.
 */
export function prepareAiProposal(raw: unknown, data: AiData, now = new Date()): AiPrepared {
  const validated = validateAiProposal(raw);
  if (!validated.ok) return { ok: false, error: validated.error };
  const proposal = validated.proposal;
  const f = proposal.fields;
  const readOnly = isAiReadOnly(proposal.type);

  switch (proposal.type) {
    case 'cadastrar_cliente': {
      const duplicate = resolveByName(data.clients, String(f.name));
      const lines = [`Nome: ${String(f.name)}`];
      if (f.phone) lines.push(`Telefone: ${String(f.phone)}`);
      if (f.city) lines.push(`Cidade: ${String(f.city)}`);
      if (f.locality) lines.push(`Bairro/localidade: ${String(f.locality)}`);
      if (f.address) lines.push(`Endereço: ${String(f.address)}`);
      if (f.notes) lines.push(`Anotação: ${String(f.notes)}`);
      if (duplicate.ok) {
        lines.push(
          `Atenção: já existe um cliente chamado ${duplicate.item.name}. Confirmar cria outro cadastro com o mesmo nome.`
        );
      }
      return { ok: true, proposal, readOnly, title: 'Cadastrar cliente?', lines };
    }

    case 'editar_cliente': {
      const resolved = resolveClient(data, f.clientId, f.clientName);
      if (!resolved.ok) return resolved;
      const client = resolved.client;
      const labels: Record<string, string> = {
        name: 'Nome',
        phone: 'Telefone',
        city: 'Cidade',
        locality: 'Bairro/localidade',
        address: 'Endereço',
        notes: 'Anotação',
      };
      const lines = [`Cliente: ${client.name}`];
      for (const key of Object.keys(labels)) {
        if (typeof f[key] === 'string' && f[key]) {
          const before = String(client[key] || '—');
          lines.push(`${labels[key]}: ${before} → ${String(f[key])}`);
        }
      }
      return {
        ok: true,
        proposal: { ...proposal, fields: { ...f, clientId: client.id, clientName: client.name } },
        readOnly,
        title: 'Alterar cliente?',
        lines,
      };
    }

    case 'lancar_venda': {
      const resolved = resolveClient(data, f.clientId, f.clientName);
      if (!resolved.ok) return resolved;
      const client = resolved.client;
      const quantity = Number(f.quantity);
      const unitPrice = Number(f.unitPrice);
      const received = Number(f.received || 0);
      const total = roundMoney(quantity * unitPrice);
      const paidNow = Math.min(received, total);
      const balance = roundMoney(total - paidNow);
      const excess = roundMoney(received - paidNow);
      const credit = clientCreditTotal(data.credits, client.id);
      const lines = [
        `Cliente: ${client.name}`,
        `Produto/serviço: ${String(f.description)}`,
        quantity !== 1
          ? `${quantity} × ${money(unitPrice)} = ${money(total)}`
          : `Total: ${money(total)}`,
        received > 0
          ? `Recebido na hora: ${money(received)} (${String(f.paymentMethod)})`
          : 'Nada recebido na hora (fiado)',
        balance > 0 ? `Saldo que fica em aberto: ${money(balance)}` : 'Venda paga na hora',
      ];
      if (excess > 0) {
        lines.push(`O excedente de ${money(excess)} vira crédito de ${client.name}.`);
      }
      if (credit > 0) {
        lines.push(
          `${client.name} tem ${money(credit)} de crédito, que abate as dívidas mais antigas primeiro.`
        );
      }
      return {
        ok: true,
        proposal: { ...proposal, fields: { ...f, clientId: client.id, clientName: client.name } },
        readOnly,
        title: 'Lançar esta venda?',
        lines,
      };
    }

    case 'registrar_recebimento': {
      const resolved = resolveClient(data, f.clientId, f.clientName);
      if (!resolved.ok) return resolved;
      const client = resolved.client;
      const amount = Number(f.amount);
      const debt = clientDebt(data, client.id);
      const credit = clientCreditTotal(data.credits, client.id);
      const lines = [
        `Cliente: ${client.name}`,
        `Valor: ${money(amount)} (${String(f.method)})`,
        debt > 0
          ? `Dívida atual: ${money(debt)} — o valor abate as vendas mais antigas primeiro`
          : 'Este cliente não tem dívida em aberto: o valor inteiro vira crédito dele',
      ];
      if (amount > debt && debt > 0) {
        lines.push(`O excedente de ${money(roundMoney(amount - debt))} vira crédito de ${client.name}.`);
      }
      if (credit > 0) {
        lines.push(
          `Antes do dinheiro novo, o crédito de ${money(credit)} de ${client.name} abate as dívidas mais antigas.`
        );
      }
      return {
        ok: true,
        proposal: { ...proposal, fields: { ...f, clientId: client.id, clientName: client.name } },
        readOnly,
        title: 'Registrar este recebimento?',
        lines,
      };
    }

    case 'consultar_saldo': {
      const resolved = resolveClient(data, f.clientId, f.clientName);
      if (!resolved.ok) return resolved;
      const client = resolved.client;
      const open = data.sales
        .filter(
          (s) =>
            s.clientId === client.id &&
            s.status !== 'Cancelada' &&
            cents(Number(s.balance || 0)) > 0
        )
        .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
      const debt = clientDebt(data, client.id);
      const credit = clientCreditTotal(data.credits, client.id);
      const lines: string[] = [];
      if (debt > 0) {
        lines.push(`${client.name} deve ${money(debt)} em ${open.length} venda(s) em aberto.`);
        for (const sale of open.slice(0, 5)) {
          lines.push(`• ${sale.description}: ${money(Number(sale.balance || 0))}`);
        }
        if (open.length > 5) lines.push(`• e mais ${open.length - 5} venda(s)…`);
      } else {
        lines.push(`${client.name} não tem saldo em aberto.`);
      }
      if (credit > 0) lines.push(`Crédito a favor de ${client.name}: ${money(credit)}.`);
      return {
        ok: true,
        proposal: { ...proposal, fields: { ...f, clientId: client.id, clientName: client.name } },
        readOnly,
        title: `Saldo de ${client.name}`,
        lines,
        answer: lines.join('\n'),
      };
    }

    case 'consultar_relatorio': {
      const period = String(f.period || 'mes');
      const start = new Date(now);
      let label = 'neste mês';
      if (period === 'hoje') {
        start.setHours(0, 0, 0, 0);
        label = 'hoje';
      } else if (period === 'semana') {
        start.setDate(start.getDate() - 6);
        start.setHours(0, 0, 0, 0);
        label = 'nos últimos 7 dias';
      } else if (period === 'total') {
        start.setTime(0);
        label = 'no total';
      } else {
        start.setDate(1);
        start.setHours(0, 0, 0, 0);
      }
      const active = data.sales.filter((s) => s.status !== 'Cancelada');
      const inPeriod = active.filter((s) => new Date(s.createdAt) >= start);
      const soldCents = inPeriod.reduce((sum, s) => sum + cents(Number(s.total || 0)), 0);
      const received = createReceivedCalculator(data.sales, data.receipts)(start, now);
      const openCents = active.reduce(
        (sum, s) => sum + Math.max(0, cents(Number(s.balance || 0))),
        0
      );
      const debtors = new Set(
        active.filter((s) => cents(Number(s.balance || 0)) > 0).map((s) => s.clientId)
      ).size;
      const lines = [
        `Vendas ${label}: ${money(fromCents(soldCents))} (${inPeriod.length} venda(s))`,
        `Recebido ${label}: ${money(received)}`,
        `Saldo total em aberto: ${money(fromCents(openCents))} de ${debtors} cliente(s)`,
      ];
      return {
        ok: true,
        proposal,
        readOnly,
        title: 'Resumo',
        lines,
        answer: lines.join('\n'),
      };
    }

    case 'criar_rota': {
      const ids = Array.isArray(f.clientIds) ? (f.clientIds as string[]) : [];
      const names = Array.isArray(f.clientNames) ? (f.clientNames as string[]) : [];
      const clients: AiClient[] = [];
      const seen = new Set<string>();
      for (const id of ids) {
        const found = data.clients.find((c) => c.id === id);
        if (!found) {
          return { ok: false, error: 'Um dos clientes da rota não foi encontrado. Confira os nomes.' };
        }
        if (!seen.has(found.id)) {
          seen.add(found.id);
          clients.push(found);
        }
      }
      for (const name of names) {
        const resolved = resolveClient(data, '', name);
        if (!resolved.ok) return resolved;
        if (!seen.has(resolved.client.id)) {
          seen.add(resolved.client.id);
          clients.push(resolved.client);
        }
      }
      if (clients.length === 0) {
        return { ok: false, error: 'A rota precisa de pelo menos um cliente.' };
      }
      const lines = [
        `Rota: ${String(f.name)}`,
        f.date ? `Data: ${formatDateOnly(String(f.date))}` : 'Sem data definida',
      ];
      if (f.city) lines.push(`Cidade: ${String(f.city)}`);
      if (f.locality) lines.push(`Bairro/localidade: ${String(f.locality)}`);
      lines.push(`Visitas (${clients.length}): ${clients.map((c) => c.name).join(', ')}`);
      return {
        ok: true,
        proposal: {
          ...proposal,
          fields: { ...f, clientIds: clients.map((c) => c.id), clientNames: clients.map((c) => c.name) },
        },
        readOnly,
        title: 'Criar esta rota?',
        lines,
      };
    }

    case 'adicionar_visita': {
      const routeResolved = resolveRoute(data, f.routeId, f.routeName);
      if (!routeResolved.ok) return routeResolved;
      const clientResolved = resolveClient(data, f.clientId, f.clientName);
      if (!clientResolved.ok) return clientResolved;
      const route = routeResolved.route;
      const client = clientResolved.client;
      if (route.visits.some((v) => v.clientId === client.id)) {
        return {
          ok: false,
          error: `${client.name} já está na rota "${route.name}".`,
        };
      }
      return {
        ok: true,
        proposal: {
          ...proposal,
          fields: {
            ...f,
            routeId: route.id,
            routeName: route.name,
            clientId: client.id,
            clientName: client.name,
          },
        },
        readOnly,
        title: 'Adicionar visita?',
        lines: [
          `Cliente: ${client.name}`,
          `Rota: ${route.name}${route.date ? ` (${formatDateOnly(route.date)})` : ''}`,
          `A rota passa a ter ${route.visits.length + 1} visita(s).`,
        ],
      };
    }
  }
}

/** Operações de sync dos registros alterados/criados/removidos de uma lista. */
function diffOps<T extends { id: string }>(
  entity: SyncEntity,
  before: T[],
  after: T[],
  labelOf: (record: T) => string
): AiSyncOp[] {
  const beforeById = new Map(before.map((r) => [r.id, r]));
  const afterIds = new Set(after.map((r) => r.id));
  const ops: AiSyncOp[] = [];
  for (const record of after) {
    const previous = beforeById.get(record.id);
    if (!previous) {
      ops.push({ entity, operation: 'criar', entityId: record.id, label: labelOf(record) });
    } else if (JSON.stringify(previous) !== JSON.stringify(record)) {
      ops.push({ entity, operation: 'editar', entityId: record.id, label: labelOf(record) });
    }
  }
  for (const record of before) {
    if (!afterIds.has(record.id)) {
      ops.push({ entity, operation: 'excluir', entityId: record.id, label: labelOf(record) });
    }
  }
  return ops;
}

export type AiExecuteOptions = {
  now?: Date;
  newId?: () => string;
};

/**
 * Executa a proposta JÁ confirmada pelo usuário. Revalida tudo contra o
 * retrato atual (o dado pode ter mudado entre propor e confirmar) e
 * devolve as listas novas; nada é gravado aqui.
 */
export function executeAiProposal(
  raw: unknown,
  data: AiData,
  options: AiExecuteOptions = {}
): { ok: true; result: AiExecuted } | { ok: false; error: string } {
  const prepared = prepareAiProposal(raw, data, options.now ?? new Date());
  if (!prepared.ok) return prepared;
  if (prepared.readOnly) {
    return { ok: false, error: 'Consulta não precisa de confirmação.' };
  }
  const proposal = prepared.proposal;
  const f = proposal.fields;
  const nowIso = (options.now ?? new Date()).toISOString();
  const newId = options.newId ?? (() => crypto.randomUUID());

  switch (proposal.type) {
    case 'cadastrar_cliente': {
      const client: AiClient = {
        id: newId(),
        name: String(f.name),
        document: '',
        phone: String(f.phone || ''),
        address: String(f.address || ''),
        city: String(f.city || ''),
        locality: String(f.locality || ''),
        neighborhood: String(f.locality || ''),
        notes: String(f.notes || ''),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      return {
        ok: true,
        result: {
          data: { ...data, clients: [...data.clients, client] },
          message: `Cliente ${client.name} cadastrado.`,
          syncOps: [{ entity: 'cliente', operation: 'criar', entityId: client.id, label: client.name }],
          changedKeys: ['nexora-clients'],
        },
      };
    }

    case 'editar_cliente': {
      const client = data.clients.find((c) => c.id === f.clientId);
      if (!client) return { ok: false, error: 'Cliente não encontrado.' };
      const updated: AiClient = { ...client, updatedAt: nowIso };
      for (const key of ['name', 'phone', 'city', 'locality', 'address', 'notes'] as const) {
        if (typeof f[key] === 'string' && f[key]) updated[key] = String(f[key]);
      }
      updated.neighborhood = String(updated.locality || '');
      const clients = data.clients.map((c) => (c.id === client.id ? updated : c));
      const syncOps: AiSyncOp[] = [
        { entity: 'cliente', operation: 'editar', entityId: client.id, label: updated.name },
      ];
      const changedKeys = ['nexora-clients'];
      let { sales, receipts, credits } = data;
      // Renomear propaga o nome denormalizado (igual a Clients.tsx).
      if (updated.name !== client.name) {
        const rename = <T extends { id: string; clientId: string; clientName: string }>(
          list: T[]
        ): T[] =>
          list.map((record) =>
            record.clientId === client.id
              ? { ...record, clientName: updated.name, updatedAt: nowIso }
              : record
          );
        const nextSales = rename(sales);
        const nextReceipts = rename(receipts);
        const nextCredits = rename(credits);
        syncOps.push(...diffOps('venda', sales, nextSales, () => updated.name));
        syncOps.push(...diffOps('recebimento', receipts, nextReceipts, () => updated.name));
        syncOps.push(...diffOps('credito', credits, nextCredits, () => updated.name));
        if (JSON.stringify(nextSales) !== JSON.stringify(sales)) changedKeys.push('nexora-sales');
        if (JSON.stringify(nextReceipts) !== JSON.stringify(receipts)) changedKeys.push('nexora-receipts');
        if (JSON.stringify(nextCredits) !== JSON.stringify(credits)) changedKeys.push('nexora-credits');
        sales = nextSales;
        receipts = nextReceipts;
        credits = nextCredits;
      }
      return {
        ok: true,
        result: {
          data: { ...data, clients, sales, receipts, credits },
          message: `Cliente ${updated.name} atualizado.`,
          syncOps,
          changedKeys,
        },
      };
    }

    case 'lancar_venda': {
      const client = data.clients.find((c) => c.id === f.clientId);
      if (!client) return { ok: false, error: 'Cliente não encontrado.' };
      const quantity = Number(f.quantity);
      const unitPrice = roundMoney(Number(f.unitPrice));
      const total = roundMoney(quantity * unitPrice);
      const receivedInput = roundMoney(Number(f.received || 0));
      const paidNow = Math.min(receivedInput, total);
      const excess = roundMoney(receivedInput - paidNow);
      const balance = roundMoney(total - paidNow);
      const sale: AiSale = {
        id: newId(),
        clientId: client.id,
        clientName: client.name,
        description: String(f.description),
        quantity,
        unitPrice,
        total,
        received: paidNow,
        balance,
        paymentMethod: String(f.paymentMethod || 'Pix'),
        status: balance === 0 ? 'Paga' : paidNow > 0 ? 'Parcial' : 'Pendente',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      let sales: AiSale[] = [sale, ...data.sales];
      let credits = data.credits;
      let receipts = data.receipts;
      const changedKeys = ['nexora-sales'];
      if (excess > 0) {
        credits = addCredit(
          credits,
          client.id,
          client.name,
          excess,
          `Pagamento excedente na venda: ${sale.description}`
        );
      }
      let creditApplied = 0;
      if (clientCreditTotal(credits, client.id) > 0) {
        const applied = applyCreditToSales(sales, credits, client.id);
        sales = applied.sales as AiSale[];
        credits = applied.credits;
        creditApplied = applied.applied;
        if (creditApplied > 0) {
          const creditReceipt: AiReceipt = {
            id: newId(),
            clientId: client.id,
            clientName: client.name,
            amount: creditApplied,
            method: 'Crédito',
            mode: 'credito',
            allocations: applied.allocations,
            createdAt: nowIso,
            updatedAt: nowIso,
          };
          receipts = [creditReceipt, ...receipts];
          changedKeys.push('nexora-receipts');
        }
      }
      if (JSON.stringify(credits) !== JSON.stringify(data.credits)) {
        changedKeys.push('nexora-credits');
      }
      const syncOps: AiSyncOp[] = [
        { entity: 'venda', operation: 'criar', entityId: sale.id, label: `${client.name} — ${sale.description}` },
        ...diffOps(
          'venda',
          data.sales,
          sales.filter((s) => s.id !== sale.id),
          (r) => `${r.clientName} — ${r.description}`
        ),
        ...diffOps('recebimento', data.receipts, receipts, (r) => `${r.clientName} — crédito`),
        ...diffOps('credito', data.credits, credits, (r) => `${r.clientName} — crédito`),
      ];
      const finalSale = sales.find((s) => s.id === sale.id) ?? sale;
      const notes = [
        `Venda de ${money(total)} para ${client.name} lançada.`,
      ];
      if (Number(finalSale.balance) > 0) {
        notes.push(`Saldo em aberto desta venda: ${money(Number(finalSale.balance))}.`);
      } else {
        notes.push('Venda paga.');
      }
      if (excess > 0) notes.push(`Excedente de ${money(excess)} virou crédito.`);
      if (creditApplied > 0) {
        notes.push(`Crédito de ${money(creditApplied)} abatido das dívidas mais antigas.`);
      }
      return {
        ok: true,
        result: {
          data: { ...data, sales, receipts, credits },
          message: notes.join(' '),
          syncOps,
          changedKeys,
        },
      };
    }

    case 'registrar_recebimento': {
      const client = data.clients.find((c) => c.id === f.clientId);
      if (!client) return { ok: false, error: 'Cliente não encontrado.' };
      const amount = roundMoney(Number(f.amount));
      // Igual a Finance.tsx (modo saldo): crédito abate primeiro.
      let sales: AiSale[] = [...data.sales];
      let credits = [...data.credits];
      let receipts = [...data.receipts];
      if (clientCreditTotal(credits, client.id) > 0) {
        const applied = applyCreditToSales(sales, credits, client.id);
        if (applied.applied > 0) {
          sales = applied.sales as AiSale[];
          credits = applied.credits;
          receipts = [
            {
              id: newId(),
              clientId: client.id,
              clientName: client.name,
              amount: applied.applied,
              method: 'Crédito',
              mode: 'credito',
              allocations: applied.allocations,
              createdAt: nowIso,
              updatedAt: nowIso,
            },
            ...receipts,
          ];
        }
      }
      const pending = sales
        .filter(
          (s) =>
            s.clientId === client.id &&
            s.status !== 'Cancelada' &&
            cents(Number(s.balance || 0)) > 0
        )
        .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
      const debtCents = pending.reduce((sum, s) => sum + cents(Number(s.balance || 0)), 0);
      let remaining = Math.min(cents(amount), debtCents);
      const allocations: AiReceipt['allocations'] = [];
      for (const sale of pending) {
        if (remaining <= 0) break;
        const applied = Math.min(remaining, cents(Number(sale.balance || 0)));
        if (applied > 0) {
          allocations.push({
            saleId: sale.id,
            description: sale.description,
            amount: fromCents(applied),
          });
          remaining -= applied;
        }
      }
      const debtPortionCents = allocations.reduce((sum, a) => sum + cents(a.amount), 0);
      const excessCents = cents(amount) - debtPortionCents;
      const excess = excessCents > 0 ? fromCents(excessCents) : 0;
      if (excess > 0) {
        credits = addCredit(
          credits,
          client.id,
          client.name,
          excess,
          `Pagamento excedente: ${money(amount)} recebido, ${money(fromCents(debtPortionCents))} abatido`
        );
      }
      sales = sales.map((sale) => {
        const applied = allocations
          .filter((a) => a.saleId === sale.id)
          .reduce((sum, a) => sum + cents(a.amount), 0);
        if (!applied) return sale;
        const newReceived = cents(Number(sale.received || 0)) + applied;
        const newBalance = Math.max(0, cents(Number(sale.total || 0)) - newReceived);
        return {
          ...sale,
          updatedAt: nowIso,
          received: fromCents(newReceived),
          balance: fromCents(newBalance),
          status: newBalance === 0 ? 'Paga' : 'Parcial',
        };
      });
      const receipt: AiReceipt = {
        id: newId(),
        clientId: client.id,
        clientName: client.name,
        amount,
        method: String(f.method || 'Pix'),
        mode: 'saldo',
        allocations,
        createdAt: nowIso,
        updatedAt: nowIso,
        creditGenerated: excess > 0 ? excess : undefined,
      };
      receipts = [receipt, ...receipts];
      const changedKeys = ['nexora-sales', 'nexora-receipts'];
      if (JSON.stringify(credits) !== JSON.stringify(data.credits)) {
        changedKeys.push('nexora-credits');
      }
      const syncOps: AiSyncOp[] = [
        {
          entity: 'recebimento',
          operation: 'criar',
          entityId: receipt.id,
          label: `${client.name} — ${money(amount)}`,
        },
        ...diffOps('venda', data.sales, sales, (r) => `${r.clientName} — ${r.description}`),
        ...diffOps(
          'recebimento',
          data.receipts,
          receipts.filter((r) => r.id !== receipt.id),
          (r) => `${r.clientName} — crédito`
        ),
        ...diffOps('credito', data.credits, credits, (r) => `${r.clientName} — crédito`),
      ];
      const remainingDebt = clientDebt({ ...data, sales }, client.id);
      const notes = [`Recebimento de ${money(amount)} de ${client.name} registrado.`];
      notes.push(
        remainingDebt > 0
          ? `Saldo restante de ${client.name}: ${money(remainingDebt)}.`
          : `${client.name} ficou sem dívida em aberto.`
      );
      if (excess > 0) notes.push(`Excedente de ${money(excess)} virou crédito.`);
      return {
        ok: true,
        result: {
          data: { ...data, sales, receipts, credits },
          message: notes.join(' '),
          syncOps,
          changedKeys,
        },
      };
    }

    case 'criar_rota': {
      const clientIds = (f.clientIds as string[]) || [];
      const route: Route = {
        id: newId(),
        name: String(f.name),
        city: String(f.city || ''),
        locality: String(f.locality || ''),
        date: String(f.date || ''),
        visits: clientIds.map((clientId) => ({ clientId, status: 'pendente' as const })),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      return {
        ok: true,
        result: {
          data: { ...data, routes: [route, ...data.routes] },
          message: `Rota "${route.name}" criada com ${route.visits.length} visita(s).`,
          syncOps: [{ entity: 'rota', operation: 'criar', entityId: route.id, label: route.name }],
          changedKeys: ['nexora-routes'],
        },
      };
    }

    case 'adicionar_visita': {
      const route = data.routes.find((r) => r.id === f.routeId);
      const client = data.clients.find((c) => c.id === f.clientId);
      if (!route || !client) return { ok: false, error: 'Rota ou cliente não encontrado.' };
      if (route.visits.some((v) => v.clientId === client.id)) {
        return { ok: false, error: `${client.name} já está na rota "${route.name}".` };
      }
      const routes = data.routes.map((r) =>
        r.id === route.id
          ? {
              ...r,
              visits: [...r.visits, { clientId: client.id, status: 'pendente' as const }],
              updatedAt: nowIso,
            }
          : r
      );
      return {
        ok: true,
        result: {
          data: { ...data, routes },
          message: `${client.name} adicionado(a) à rota "${route.name}".`,
          syncOps: [{ entity: 'rota', operation: 'editar', entityId: route.id, label: route.name }],
          changedKeys: ['nexora-routes'],
        },
      };
    }

    default:
      return { ok: false, error: 'Ação não permitida para o assistente.' };
  }
}
