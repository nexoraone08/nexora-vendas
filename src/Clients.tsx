import { useEffect, useState } from 'react';

type Client = {
  id: string;
  name: string;
  document: string;
  phone: string;
  address: string;
  notes: string;
};

const emptyClient: Client = {
  id: '',
  name: '',
  document: '',
  phone: '',
  address: '',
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

    if (editing) {
      setClients(clients.map((client) =>
        client.id === form.id ? form : client
      ));
    } else {
      setClients([...clients, { ...form, id: crypto.randomUUID() }]);
    }

    setForm(emptyClient);
    setEditing(false);
  }

  function editClient(client: Client) {
    setForm(client);
    setEditing(true);
  }

  function deleteClient(id: string) {
    if (confirm('Deseja realmente excluir este cliente?')) {
      setClients(clients.filter((client) => client.id !== id));
      if (form.id === id) {
        setForm(emptyClient);
        setEditing(false);
      }
    }
  }

  const filteredClients = clients.filter((client) =>
    (client.name + ' ' + client.document + ' ' + client.phone)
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
          placeholder="Rua, número, bairro e cidade"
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
