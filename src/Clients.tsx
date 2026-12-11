import { useEffect, useState } from 'react';
import { enqueueSyncOperation } from './nexoraData';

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
      return JSON.parse(localStorage.getItem('nexora-clients') || '[]');
    } catch {
      return [];
    }
  });

  const [form, setForm] = useState<Client>(emptyClient);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    localStorage.setItem('nexora-clients', JSON.stringify(clients));
  }, [clients]);

  function saveClient() {
    if (!form.name.trim()) {
      alert('Informe o nome do cliente.');
      return;
    }

    // Cidade e bairro/localidade são campos separados (Rotas filtra por eles).
    // Mantemos `neighborhood` igual a `locality` para compatibilidade.
    const normalized: Client = {
      ...form,
      city: (form.city || '').trim(),
      locality: (form.locality || form.neighborhood || '').trim(),
      neighborhood: (form.locality || form.neighborhood || '').trim(),
    };

    if (editing) {
      setClients(clients.map((client) =>
        client.id === form.id ? normalized : client
      ));
      enqueueSyncOperation('cliente', 'editar', normalized.id, normalized.name);
    } else {
      const created = { ...normalized, id: crypto.randomUUID() };
      setClients([...clients, created]);
      enqueueSyncOperation('cliente', 'criar', created.id, created.name);
    }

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
    try {
      const sales = JSON.parse(localStorage.getItem('nexora-sales') || '[]') as { clientId?: string }[];
      salesCount = sales.filter((sale) => sale.clientId === id).length;
      const receipts = JSON.parse(localStorage.getItem('nexora-receipts') || '[]') as { clientId?: string }[];
      receiptsCount = receipts.filter((receipt) => receipt.clientId === id).length;
    } catch {
      salesCount = 0;
      receiptsCount = 0;
    }

    if (salesCount > 0 || receiptsCount > 0) {
      alert(
        `Não é possível excluir este cliente: ele possui ${salesCount} venda(s) e ${receiptsCount} recebimento(s) registrado(s).\n\n` +
        'Excluir o cliente deixaria essas vendas sem dono: elas continuariam nos totais, mas sumiriam do extrato do cliente.\n\n' +
        'Se precisar, edite os dados do cliente em vez de excluí-lo.'
      );
      return;
    }

    if (confirm('Deseja realmente excluir este cliente?')) {
      const removed = clients.find((client) => client.id === id);
      setClients(clients.filter((client) => client.id !== id));
      enqueueSyncOperation('cliente', 'excluir', id, removed?.name || '');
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

  const fieldStyle = {
    width: '100%',
    padding: 11,
    border: '1px solid #d5d9e2',
    borderRadius: 8,
    marginTop: 6,
    marginBottom: 14,
    boxSizing: 'border-box' as const,
  };

  return (
    <div>
      <section style={{ background: '#fff', padding: 22, borderRadius: 12, marginBottom: 22 }}>
        <h2>{editing ? 'Editar cliente' : 'Cadastrar cliente'}</h2>

        <label>Nome completo ou razão social *</label>
        <input
          style={fieldStyle}
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
          placeholder="Nome do cliente"
        />

        <label>CPF ou CNPJ</label>
        <input
          style={fieldStyle}
          value={form.document}
          onChange={(e) => setForm({ ...form, document: e.target.value })}
          placeholder="Documento do cliente"
        />

        <label>Telefone / WhatsApp</label>
        <input
          style={fieldStyle}
          value={form.phone}
          onChange={(e) => setForm({ ...form, phone: e.target.value })}
          placeholder="(00) 00000-0000"
        />

        <label>Endereço</label>
        <input
          style={fieldStyle}
          value={form.address}
          onChange={(e) => setForm({ ...form, address: e.target.value })}
          placeholder="Rua, número"
        />

        <label>Cidade</label>
        <input
          style={fieldStyle}
          value={form.city || ''}
          onChange={(e) => setForm({ ...form, city: e.target.value })}
          placeholder="Cidade"
        />

        <label>Bairro / localidade</label>
        <input
          style={fieldStyle}
          value={form.locality || ''}
          onChange={(e) => setForm({ ...form, locality: e.target.value, neighborhood: e.target.value })}
          placeholder="Bairro ou comunidade"
        />

        <label>Observações</label>
        <textarea
          style={fieldStyle}
          rows={3}
          value={form.notes}
          onChange={(e) => setForm({ ...form, notes: e.target.value })}
          placeholder="Informações adicionais sobre o cliente"
        />

        <button className="new-sale" onClick={saveClient}>
          {editing ? 'Salvar alterações' : 'Cadastrar cliente'}
        </button>

        {editing && (
          <button
            onClick={() => {
              setForm(emptyClient);
              setEditing(false);
            }}
            style={{ marginLeft: 10, padding: 11, cursor: 'pointer' }}
          >
            Cancelar
          </button>
        )}
      </section>

      <section style={{ background: '#fff', padding: 22, borderRadius: 12 }}>
        <h2>Clientes cadastrados ({clients.length})</h2>

        <input
          style={fieldStyle}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Pesquisar por nome, documento ou telefone..."
        />

        {filteredClients.length === 0 ? (
          <p>Nenhum cliente encontrado.</p>
        ) : (
          filteredClients.map((client) => (
            <div
              key={client.id}
              style={{
                borderTop: '1px solid #e5e7eb',
                padding: '16px 0',
                display: 'flex',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div>
                <strong>{client.name}</strong>
                <p>{client.document || 'Sem CPF/CNPJ'}</p>
                <p>{client.phone || 'Sem telefone'}</p>
                <small>{client.address}</small>
                {((client.locality || client.neighborhood || '') || client.city) && (
                  <small style={{ display: 'block' }}>
                    {[(client.locality || client.neighborhood || ''), client.city].filter(Boolean).join(' · ')}
                  </small>
                )}
              </div>

              <div>
                <button onClick={() => editClient(client)}>Editar</button>
                <button
                  onClick={() => deleteClient(client.id)}
                  style={{ marginLeft: 8 }}
                >
                  Excluir
                </button>
              </div>
            </div>
          ))
        )}
      </section>
    </div>
  );
}

export default Clients;
