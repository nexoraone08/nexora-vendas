import { useEffect, useState } from 'react';
import { enqueueSyncOperation, enqueueRecordChanges, whatsappUrl, readStorage, writeStorage } from './nexoraData';
import Card from './components/Card';
import Button from './components/Button';
import Badge from './components/Badge';
import { showToast } from './components/Toast';
import { IconClients, IconWhatsApp } from './icons';

type Client = {
  id: string;
  name: string;
  document: string;
  phone: string;
  address: string;
  /** Cidade separada (usada pelos filtros de Rotas). */
  city?: string;
  /** Bairro / localidade (usado pelos filtros de Rotas). */
  locality?: string;
  /** Alias antigo de locality, mantido para compatibilidade. */
  neighborhood?: string;
  notes: string;
  createdAt?: string;
  updatedAt?: string;
};

const emptyClient: Client = {
  id: '',
  name: '',
  document: '',
  phone: '',
  address: '',
  city: '',
  locality: '',
  neighborhood: '',
  notes: '',
};

function Clients() {
  const [clients, setClients] = useState<Client[]>(() => {
    try {
      return readStorage('nexora-clients', []);
    } catch {
      return [];
    }
  });

  const [form, setForm] = useState<Client>(emptyClient);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    writeStorage('nexora-clients', clients);
  }, [clients]);

  function saveClient() {
    if (!form.name.trim()) {
      showToast('Informe o nome do cliente.', 'error');
      return;
    }

    // Cidade e bairro/localidade são campos separados (Rotas filtra por eles).
    // Mantemos `neighborhood` igual a `locality` para compatibilidade.
    const normalized: Client = {
      ...form,
      updatedAt: new Date().toISOString(),
      city: (form.city || '').trim(),
      locality: (form.locality || form.neighborhood || '').trim(),
      neighborhood: (form.locality || form.neighborhood || '').trim(),
    };

    if (editing) {
      const previous = clients.find((client) => client.id === form.id);
      setClients(clients.map((client) =>
        client.id === form.id ? normalized : client
      ));
      enqueueSyncOperation('cliente', 'editar', normalized.id, normalized.name);
      // Nome denormalizado acompanha a renomeação (v8.8): vendas,
      // recebimentos, créditos e encomendas deste cliente atualizam o
      // clientName local e sincronizam a correção.
      if (previous && previous.name !== normalized.name) {
        const lists: [Parameters<typeof enqueueRecordChanges>[0], string][] = [
          ['venda', 'nexora-sales'],
          ['recebimento', 'nexora-receipts'],
          ['credito', 'nexora-credits'],
          ['encomenda', 'nexora-orders'],
        ];
        for (const [entity, key] of lists) {
          const before = readStorage<({ id: string } & Record<string, unknown>)[]>(key, []);
          const after = before.map((record) =>
            record.clientId === normalized.id
              ? { ...record, clientName: normalized.name, updatedAt: new Date().toISOString() }
              : record
          );
          if (JSON.stringify(after) !== JSON.stringify(before)) {
            writeStorage(key, after);
            enqueueRecordChanges(entity, before, after, () => normalized.name);
          }
        }
      }
    } else {
      const created = { ...normalized, id: crypto.randomUUID(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      setClients([...clients, created]);
      enqueueSyncOperation('cliente', 'criar', created.id, created.name);
    }

    showToast(editing ? 'Cliente atualizado com sucesso!' : 'Cliente cadastrado com sucesso!', 'success');
    setForm(emptyClient);
    setEditing(false);
  }

  function editClient(client: Client) {
    // Clientes antigos podem não ter cidade/bairro: ficam em branco, sem apagar nada.
    setForm({
      ...client,
      city: client.city || '',
      locality: client.locality || client.neighborhood || '',
      neighborhood: client.locality || client.neighborhood || '',
    });
    setEditing(true);
  }

  function deleteClient(id: string) {
    // Bloqueia a exclusão quando o cliente tem vendas ou recebimentos,
    // para não deixar vendas órfãs (que somem do Extrato mas continuam nos totais).
    let salesCount = 0;
    let receiptsCount = 0;
    let creditsCount = 0;
    let ordersCount = 0;
    let routesCount = 0;
    try {
      const sales = readStorage<{ clientId?: string }[]>('nexora-sales', []);
      salesCount = sales.filter((sale) => sale.clientId === id).length;
      const receipts = readStorage<{ clientId?: string }[]>('nexora-receipts', []);
      receiptsCount = receipts.filter((receipt) => receipt.clientId === id).length;
      const credits = readStorage<{ clientId?: string }[]>('nexora-credits', []);
      creditsCount = credits.filter((credit) => credit.clientId === id).length;
      const orders = readStorage<{ clientId?: string }[]>('nexora-orders', []);
      ordersCount = orders.filter((order) => order.clientId === id).length;
      const routes = readStorage<{ visits?: { clientId?: string }[] }[]>('nexora-routes', []);
      routesCount = routes.filter((route) =>
        (route.visits || []).some((visit) => visit.clientId === id)
      ).length;
    } catch {
      salesCount = 0;
      receiptsCount = 0;
    }

    const linked = salesCount + receiptsCount + creditsCount + ordersCount + routesCount;
    if (linked > 0) {
      showToast(
        `Não é possível excluir este cliente: ele possui ${salesCount} venda(s), ${receiptsCount} recebimento(s), ${creditsCount} crédito(s), ${ordersCount} encomenda(s) e está em ${routesCount} rota(s). Excluir o cliente deixaria esses registros sem dono. Se precisar, edite os dados do cliente em vez de excluí-lo.`,
        'error'
      );
      return;
    }

    if (confirm('Deseja realmente excluir este cliente?')) {
      const removed = clients.find((client) => client.id === id);
      setClients(clients.filter((client) => client.id !== id));
      enqueueSyncOperation('cliente', 'excluir', id, removed?.name || '');
      showToast('Cliente excluído com sucesso!', 'success');
      if (form.id === id) {
        setForm(emptyClient);
        setEditing(false);
      }
    }
  }

  const filteredClients = clients.filter((client) =>
    (client.name + ' ' + client.document + ' ' + client.phone + ' ' +
      (client.city || '') + ' ' + (client.locality || client.neighborhood || ''))
      .toLowerCase()
      .includes(search.toLowerCase())
  );

  return (
    <div className="nx-page">
      <header className="topbar">
        <div>
          <h1>Clientes</h1>
          <p>Cadastre e encontre seus clientes.</p>
        </div>
      </header>

      <Card title={editing ? 'Editar cliente' : 'Cadastrar cliente'}>
        <div className="nx-form-grid">
          <div className="nx-field nx-field-wide">
            <label htmlFor="client-name">Nome completo ou razão social *</label>
            <input id="client-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Nome do cliente" />
          </div>
          <div className="nx-field">
            <label htmlFor="client-document">CPF ou CNPJ</label>
            <input id="client-document" value={form.document} onChange={(e) => setForm({ ...form, document: e.target.value })} placeholder="Documento do cliente" />
          </div>
          <div className="nx-field">
            <label htmlFor="client-phone">Telefone / WhatsApp</label>
            <input id="client-phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="(00) 00000-0000" />
          </div>
          <div className="nx-field nx-field-wide">
            <label htmlFor="client-address">Endereço</label>
            <input id="client-address" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="Rua, número" />
          </div>
          <div className="nx-field">
            <label htmlFor="client-city">Cidade</label>
            <input id="client-city" value={form.city || ''} onChange={(e) => setForm({ ...form, city: e.target.value })} placeholder="Cidade" />
          </div>
          <div className="nx-field">
            <label htmlFor="client-locality">Bairro / localidade</label>
            <input id="client-locality" value={form.locality || ''} onChange={(e) => setForm({ ...form, locality: e.target.value, neighborhood: e.target.value })} placeholder="Bairro ou comunidade" />
          </div>
          <div className="nx-field nx-field-wide">
            <label htmlFor="client-notes">Observações</label>
            <textarea id="client-notes" rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Informações adicionais sobre o cliente" />
          </div>
        </div>

        <div className="nx-actions">
          <Button variant="primary" onClick={saveClient}>
            {editing ? 'Salvar alterações' : 'Cadastrar cliente'}
          </Button>
          {editing && (
            <Button variant="secondary" onClick={() => { setForm(emptyClient); setEditing(false); }}>
              Cancelar
            </Button>
          )}
        </div>
      </Card>

      <Card title={`Clientes cadastrados (${clients.length})`}>
        <input
          className="nx-search-input"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Pesquisar por nome, documento ou telefone..."
          aria-label="Pesquisar clientes"
        />

        {filteredClients.length === 0 ? (
          <div className="nx-empty">
            <IconClients size={28} />
            <strong>Nenhum cliente encontrado</strong>
            <p>{clients.length === 0 ? 'Cadastre o primeiro cliente no formulário acima.' : 'Tente outra pesquisa.'}</p>
          </div>
        ) : (
          <div className="nx-list">
            {filteredClients.map((client) => {
              const place = [(client.locality || client.neighborhood || ''), client.city].filter(Boolean).join(' · ');
              const wa = client.phone ? whatsappUrl(client.phone, `Olá, ${client.name}! Aqui é do NEXORA VENDAS.`) : '';
              return (
                <div key={client.id} className="nx-list-item">
                  <div className="nx-avatar" aria-hidden="true">
                    {(client.name || '?').trim().charAt(0).toUpperCase()}
                  </div>
                  <div className="nx-list-main">
                    <div className="nx-list-title">
                      <strong>{client.name}</strong>
                      {place && <Badge tone="info">{place}</Badge>}
                    </div>
                    <p>{client.document || 'Sem CPF/CNPJ'} · {client.phone || 'Sem telefone'}</p>
                    {client.address && <small>{client.address}</small>}
                  </div>
                  <div className="nx-actions">
                    {wa && (
                      <a className="nx-btn nx-btn-whatsapp nx-btn-sm" href={wa} target="_blank" rel="noopener noreferrer">
                        <IconWhatsApp size={16} />
                        WhatsApp
                      </a>
                    )}
                    <Button variant="secondary" size="small" onClick={() => editClient(client)}>Editar</Button>
                    <Button variant="danger" size="small" onClick={() => deleteClient(client.id)}>Excluir</Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}

export default Clients;
