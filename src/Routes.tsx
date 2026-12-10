import { useMemo, useState } from 'react';

type Client = {
  id: string;
  name: string;
  phone?: string;
  address?: string;
  city?: string;
  locality?: string;
};

type Sale = {
  clientId: string;
  balance: number;
  status: string;
};

function readStorage<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback;
  } catch {
    return fallback;
  }
}

const money = (value: number) =>
  value.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });

function Routes() {
  const [clients] = useState<Client[]>(() =>
    readStorage('nexora-clients', [])
  );
  const [sales] = useState<Sale[]>(() =>
    readStorage('nexora-sales', [])
  );
  const [city, setCity] = useState('');
  const [locality, setLocality] = useState('');
  const [onlyDebtors, setOnlyDebtors] = useState(true);
  const [selected, setSelected] = useState<string[]>([]);

  const balances = useMemo(() => {
    const result: Record<string, number> = {};
    sales.forEach(sale => {
      if (sale.status !== 'Cancelada') {
        result[sale.clientId] =
          (result[sale.clientId] || 0) + Number(sale.balance || 0);
      }
    });
    return result;
  }, [sales]);

  const cities = [...new Set(
    clients.map(c => c.city?.trim()).filter(Boolean) as string[]
  )].sort();

  const localities = [...new Set(
    clients
      .filter(c => !city || c.city === city)
      .map(c => c.locality?.trim())
      .filter(Boolean) as string[]
  )].sort();

  const filtered = clients.filter(client => {
    const debt = balances[client.id] || 0;
    return (!onlyDebtors || debt > 0) &&
      (!city || client.city === city) &&
      (!locality || client.locality === locality);
  });

  const totalPending = filtered.reduce(
    (sum, client) => sum + (balances[client.id] || 0), 0
  );

  const selectedClients = selected
    .map(id => clients.find(c => c.id === id))
    .filter((c): c is Client => Boolean(c));

  const selectedWithAddress = selectedClients.filter(c => c.address?.trim());

  function toggleClient(id: string) {
    setSelected(current =>
      current.includes(id)
        ? current.filter(item => item !== id)
        : [...current, id]
    );
  }

  function openMap(client: Client) {
    const query = [client.address, client.locality, client.city, 'Brasil']
      .filter(Boolean).join(', ');
    window.open(
      'https://www.openstreetmap.org/search?query=' +
        encodeURIComponent(query),
      '_blank',
      'noopener,noreferrer'
    );
  }

  function openRoute() {
    if (selectedWithAddress.length === 0) {
      alert('Selecione clientes com endereço cadastrado.');
      return;
    }

    const addresses = selectedWithAddress.map(c =>
      [c.address, c.locality, c.city, 'Brasil']
        .filter(Boolean).join(', ')
    );

    const destination = encodeURIComponent(addresses[addresses.length - 1]);
    const waypoints = addresses.slice(0, -1)
      .map(encodeURIComponent).join('|');

    const url = 'https://www.google.com/maps/dir/?api=1&destination=' +
      destination +
      (waypoints ? '&waypoints=' + waypoints : '');

    window.open(url, '_blank', 'noopener,noreferrer');
  }

  const cardStyle = {
    background: '#fff',
    border: '1px solid #e5eaf1',
    borderRadius: 14,
    padding: 18,
  };

  const selectStyle = {
    width: '100%',
    padding: 12,
    border: '1px solid #d5dce7',
    borderRadius: 9,
    background: '#fff',
    marginTop: 7,
  };

  return (
    <div style={{ display: 'grid', gap: 20 }}>
      <header>
        <h1 style={{ fontSize: 27, color: '#172b4d' }}>
          Rotas e Cobranças
        </h1>
        <p style={{ color: '#718096', marginTop: 7 }}>
          Organize suas visitas e acompanhe os clientes com valores pendentes.
        </p>
      </header>

      <section style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
        gap: 14,
      }}>
        <div style={cardStyle}>
          <small style={{ color: '#718096' }}>Clientes encontrados</small>
          <h2 style={{ fontSize: 27, marginTop: 8 }}>{filtered.length}</h2>
        </div>
        <div style={cardStyle}>
          <small style={{ color: '#718096' }}>Total a cobrar</small>
          <h2 style={{ fontSize: 24, color: '#d94848', marginTop: 8 }}>
            {money(totalPending)}
          </h2>
        </div>
        <div style={cardStyle}>
          <small style={{ color: '#718096' }}>Visitas selecionadas</small>
          <h2 style={{ fontSize: 27, marginTop: 8 }}>{selected.length}</h2>
        </div>
      </section>

      <section style={cardStyle}>
        <h3 style={{ marginBottom: 15 }}>Filtrar clientes</h3>
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
          gap: 14,
        }}>
          <label>
            Cidade
            <select style={selectStyle} value={city}
              onChange={e => { setCity(e.target.value); setLocality(''); }}>
              <option value="">Todas as cidades</option>
              {cities.map(item => <option key={item}>{item}</option>)}
            </select>
          </label>
          <label>
            Comunidade / bairro
            <select style={selectStyle} value={locality}
              onChange={e => setLocality(e.target.value)}>
              <option value="">Todas as comunidades</option>
              {localities.map(item => <option key={item}>{item}</option>)}
            </select>
          </label>
        </div>
        <label style={{
          display: 'flex', alignItems: 'center', gap: 9,
          marginTop: 17, cursor: 'pointer',
        }}>
          <input type="checkbox" checked={onlyDebtors}
            onChange={e => setOnlyDebtors(e.target.checked)} />
          Mostrar somente clientes devedores
        </label>
      </section>

      <section style={cardStyle}>
        <div style={{
          display: 'flex', justifyContent: 'space-between',
          alignItems: 'center', gap: 12, flexWrap: 'wrap',
          marginBottom: 15,
        }}>
          <h3>Clientes para visita</h3>
          <button className="new-sale" onClick={openRoute}
            disabled={selected.length === 0}>
            Abrir rota no mapa ({selected.length})
          </button>
        </div>

        {filtered.length === 0 ? (
          <p style={{ color: '#718096', padding: 18 }}>
            Nenhum cliente encontrado com esses filtros.
            Cadastre cidade e comunidade no cadastro de clientes para
            utilizar os filtros.
          </p>
        ) : filtered.map(client => {
          const debt = balances[client.id] || 0;
          return (
            <div key={client.id} style={{
              borderTop: '1px solid #edf0f5',
              padding: '15px 4px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              flexWrap: 'wrap',
            }}>
              <label style={{
                display: 'flex', alignItems: 'center',
                gap: 12, flex: 1, minWidth: 180,
                cursor: 'pointer',
              }}>
                <input type="checkbox"
                  checked={selected.includes(client.id)}
                  onChange={() => toggleClient(client.id)} />
                <span>
                  <strong>{client.name}</strong>
                  <small style={{
                    display: 'block', color: '#718096', marginTop: 4,
                  }}>
                    {[client.locality, client.city, client.address]
                      .filter(Boolean).join(' · ') || 'Endereço não informado'}
                  </small>
                </span>
              </label>
              <div style={{ textAlign: 'right' }}>
                <strong style={{ color: debt > 0 ? '#d94848' : '#16834a' }}>
                  {debt > 0 ? money(debt) : 'Em dia'}
                </strong>
                <div>
                  {client.address?.trim() ? (
                    <button onClick={() => openMap(client)}
                      style={{ marginTop: 6, cursor: 'pointer' }}>
                      Ver no mapa
                    </button>
                  ) : (
                    <small style={{ display: 'block', color: '#9a6b28' }}>
                      Sem endereço para navegação
                    </small>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </section>

      <section style={cardStyle}>
        <h3>Sequência de visitas</h3>
        {selectedClients.length === 0 ? (
          <p style={{ color: '#718096', marginTop: 10 }}>
            Selecione clientes acima para montar sua lista de visitas.
          </p>
        ) : (
          <ol style={{ paddingLeft: 22, marginTop: 12 }}>
            {selectedClients.map((client, index) => (
              <li key={client.id} style={{ padding: '7px 0' }}>
                <strong>{index + 1}. {client.name}</strong>
                <small style={{ display: 'block', color: '#718096' }}>
                  {client.address || 'Endereço não informado'}
                </small>
              </li>
            ))}
          </ol>
        )}
        <small style={{ display: 'block', color: '#718096', marginTop: 12 }}>
          A ordem segue a seleção. O aplicativo de mapas poderá sugerir
          o trajeto conforme os endereços informados.
        </small>
      </section>
    </div>
  );
}

export default Routes;
