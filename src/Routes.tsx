// Rotas e Cobranças do NEXORA VENDAS (v3).
// A rota é uma entidade salva no LocalStorage (chave nexora-routes):
// nome, cidade, bairro/localidade, data opcional e lista de visitas
// com ordem e status (pendente / realizada). O mesmo cliente pode
// estar em várias rotas. Cobrança por WhatsApp usa só link wa.me,
// sem API paga.

import { useEffect, useMemo, useState } from 'react';
import {
  loadRoutes,
  saveRoutes,
  money,
  billingMessage,
  whatsappUrl,
  enqueueSyncOperation,
  type Route,
  type RouteVisit,
} from './nexoraData';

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

const inputStyle = {
  width: '100%',
  padding: 12,
  border: '1px solid #d5dce7',
  borderRadius: 9,
  background: '#fff',
  marginTop: 7,
  boxSizing: 'border-box' as const,
};

const smallButton = {
  padding: '8px 12px',
  cursor: 'pointer',
  borderRadius: 8,
  border: '1px solid #d5dce7',
  background: '#fff',
} as const;

function Routes({ onViewStatement }: { onViewStatement?: (clientId: string) => void }) {
  const [clients] = useState<Client[]>(() => readStorage('nexora-clients', []));
  const [sales] = useState<Sale[]>(() => readStorage('nexora-sales', []));

  const [routes, setRoutes] = useState<Route[]>(() => loadRoutes());
  // 'list' | 'form' | 'detail'
  const [view, setView] = useState<'list' | 'form' | 'detail'>('list');
  const [activeRouteId, setActiveRouteId] = useState('');

  // Formulário de criar/editar rota.
  const [routeName, setRouteName] = useState('');
  const [routeCity, setRouteCity] = useState('');
  const [routeLocality, setRouteLocality] = useState('');
  const [routeDate, setRouteDate] = useState('');
  const [selected, setSelected] = useState<string[]>([]);

  // Filtros da escolha de clientes.
  const [city, setCity] = useState('');
  const [locality, setLocality] = useState('');
  const [onlyDebtors, setOnlyDebtors] = useState(true);

  const [dragId, setDragId] = useState('');

  useEffect(() => {
    saveRoutes(routes);
  }, [routes]);

  const balances = useMemo(() => {
    const result: Record<string, number> = {};
    sales.forEach((sale) => {
      if (sale.status !== 'Cancelada') {
        result[sale.clientId] = (result[sale.clientId] || 0) + Number(sale.balance || 0);
      }
    });
    return result;
  }, [sales]);

  const debtOf = (clientId: string) => balances[clientId] || 0;

  const cities = [...new Set(clients.map((c) => c.city?.trim()).filter(Boolean) as string[])].sort();

  const localities = [...new Set(
    clients
      .filter((c) => !city || c.city === city)
      .map((c) => c.locality?.trim())
      .filter(Boolean) as string[]
  )].sort();

  // Cidades e bairros que já existem nas rotas, para o formulário.
  const routeCities = [...new Set(routes.map((r) => r.city.trim()).filter(Boolean))].sort();
  const routeLocalities = [...new Set(
    routes
      .filter((r) => !routeCity || r.city === routeCity)
      .map((r) => r.locality.trim())
      .filter(Boolean)
  )].sort();

  const filtered = clients.filter((client) => {
    const debt = debtOf(client.id);
    return (
      (!onlyDebtors || debt > 0) &&
      (!city || client.city === city) &&
      (!locality || client.locality === locality)
    );
  });

  const totalPending = filtered.reduce((sum, client) => sum + debtOf(client.id), 0);

  const activeRoute = routes.find((r) => r.id === activeRouteId);

  const activeVisits = (activeRoute?.visits || [])
    .map((visit) => ({
      visit,
      client: clients.find((c) => c.id === visit.clientId),
    }))
    .filter((item): item is { visit: RouteVisit; client: Client } => Boolean(item.client));

  const activeDone = activeVisits.filter((item) => item.visit.status === 'realizada').length;
  const activeDebt = activeVisits.reduce((sum, item) => sum + debtOf(item.client.id), 0);

  function startCreate(keepSelected = false) {
    setRouteName('');
    setRouteCity('');
    setRouteLocality('');
    setRouteDate('');
    if (!keepSelected) setSelected([]);
    setCity('');
    setLocality('');
    setActiveRouteId('');
    setView('form');
  }

  function startEdit(route: Route) {
    setRouteName(route.name);
    setRouteCity(route.city);
    setRouteLocality(route.locality);
    setRouteDate(route.date);
    setSelected(route.visits.map((v) => v.clientId));
    setCity(route.city);
    setLocality(route.locality);
    setActiveRouteId(route.id);
    setView('form');
  }

  function toggleClient(id: string) {
    setSelected((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
    );
  }

  function saveRoute() {
    if (!routeName.trim()) {
      alert('Dê um nome para a rota, por exemplo: "Centro — manhã".');
      return;
    }
    if (selected.length === 0) {
      alert('Selecione pelo menos um cliente para a rota.');
      return;
    }
    const now = new Date().toISOString();
    if (activeRouteId) {
      // Edição: mantém o status de visita de quem já estava na rota.
      const previous = routes.find((r) => r.id === activeRouteId);
      const previousByClient = new Map(
        (previous?.visits || []).map((v) => [v.clientId, v])
      );
      const visits: RouteVisit[] = selected.map((clientId) => {
        const old = previousByClient.get(clientId);
        return old ? { ...old } : { clientId, status: 'pendente' as const };
      });
      setRoutes((current) =>
        current.map((r) =>
          r.id === activeRouteId
            ? { ...r, name: routeName.trim(), city: routeCity.trim(), locality: routeLocality.trim(), date: routeDate, visits, updatedAt: now }
            : r
        )
      );
      enqueueSyncOperation('rota', 'editar', activeRouteId, routeName.trim());
      setView('detail');
    } else {
      const route: Route = {
        id: crypto.randomUUID(),
        name: routeName.trim(),
        city: routeCity.trim(),
        locality: routeLocality.trim(),
        date: routeDate,
        visits: selected.map((clientId) => ({ clientId, status: 'pendente' as const })),
        createdAt: now,
        updatedAt: now,
      };
      setRoutes((current) => [route, ...current]);
      enqueueSyncOperation('rota', 'criar', route.id, route.name);
      setActiveRouteId(route.id);
      setView('detail');
    }
  }

  function deleteRoute(route: Route) {
    if (!window.confirm(`Excluir a rota "${route.name}"? As vendas e os clientes não são apagados, só a rota.`)) return;
    setRoutes((current) => current.filter((r) => r.id !== route.id));
    enqueueSyncOperation('rota', 'excluir', route.id, route.name);
    setActiveRouteId('');
    setView('list');
  }

  function updateVisits(routeId: string, visits: RouteVisit[]) {
    setRoutes((current) =>
      current.map((r) =>
        r.id === routeId ? { ...r, visits, updatedAt: new Date().toISOString() } : r
      )
    );
    const route = routes.find((r) => r.id === routeId);
    enqueueSyncOperation('rota', 'editar', routeId, route?.name || '');
  }

  function moveVisit(index: number, direction: -1 | 1) {
    if (!activeRoute) return;
    const next = [...activeRoute.visits];
    const target = index + direction;
    if (target < 0 || target >= next.length) return;
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    updateVisits(activeRoute.id, next);
  }

  function moveVisitTo(fromIndex: number, toIndex: number) {
    if (!activeRoute || fromIndex === toIndex) return;
    const next = [...activeRoute.visits];
    const [item] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, item);
    updateVisits(activeRoute.id, next);
  }

  function toggleVisit(clientId: string) {
    if (!activeRoute) return;
    updateVisits(
      activeRoute.id,
      activeRoute.visits.map((v) =>
        v.clientId === clientId
          ? v.status === 'realizada'
            ? { clientId, status: 'pendente' as const }
            : { clientId, status: 'realizada' as const, doneAt: new Date().toISOString() }
          : v
      )
    );
  }

  function openMap(client: Client) {
    const query = [client.address, client.locality, client.city, 'Brasil']
      .filter(Boolean)
      .join(', ');
    window.open(
      'https://www.openstreetmap.org/search?query=' + encodeURIComponent(query),
      '_blank',
      'noopener,noreferrer'
    );
  }

  function openRouteMap(visits: { client: Client }[]) {
    const withAddress = visits.map((item) => item.client).filter((c) => c.address?.trim());
    if (withAddress.length === 0) {
      alert('Nenhum cliente desta rota tem endereço cadastrado.');
      return;
    }
    const addresses = withAddress.map((c) =>
      [c.address, c.locality, c.city, 'Brasil'].filter(Boolean).join(', ')
    );
    const destination = encodeURIComponent(addresses[addresses.length - 1]);
    const waypoints = addresses.slice(0, -1).map(encodeURIComponent).join('|');
    const url =
      'https://www.google.com/maps/dir/?api=1&destination=' +
      destination +
      (waypoints ? '&waypoints=' + waypoints : '');
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  function chargeClient(client: Client) {
    const debt = debtOf(client.id);
    if (debt <= 0) {
      alert(`${client.name} não tem saldo em aberto.`);
      return;
    }
    const url = whatsappUrl(client.phone, billingMessage(client.name, debt));
    if (!url) {
      alert(`${client.name} não tem telefone cadastrado. Cadastre o telefone em Clientes para cobrar pelo WhatsApp.`);
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  function openStatement(clientId: string) {
    if (onViewStatement) {
      onViewStatement(clientId);
    }
  }

  const selectedClients = selected
    .map((id) => clients.find((c) => c.id === id))
    .filter((c): c is Client => Boolean(c));

  // -------------------------------------------------------------------------
  // Vista: detalhe da rota
  // -------------------------------------------------------------------------
  if (view === 'detail' && activeRoute) {
    return (
      <div style={{ display: 'grid', gap: 20 }}>
        <header>
          <button style={smallButton} onClick={() => setView('list')}>
            ← Todas as rotas
          </button>
          <h1 style={{ fontSize: 27, color: '#172b4d', marginTop: 14 }}>{activeRoute.name}</h1>
          <p style={{ color: '#718096', marginTop: 7 }}>
            {[activeRoute.locality, activeRoute.city].filter(Boolean).join(' · ') || 'Sem cidade informada'}
            {activeRoute.date
              ? ` · ${new Date(activeRoute.date + 'T12:00:00').toLocaleDateString('pt-BR')}`
              : ''}
          </p>
        </header>

        <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 14 }}>
          <div style={cardStyle}>
            <small style={{ color: '#718096' }}>Visitas</small>
            <h2 style={{ fontSize: 27, marginTop: 8 }}>{activeVisits.length}</h2>
          </div>
          <div style={cardStyle}>
            <small style={{ color: '#718096' }}>Realizadas</small>
            <h2 style={{ fontSize: 27, marginTop: 8, color: '#16834a' }}>{activeDone}</h2>
          </div>
          <div style={cardStyle}>
            <small style={{ color: '#718096' }}>Pendentes</small>
            <h2 style={{ fontSize: 27, marginTop: 8 }}>{activeVisits.length - activeDone}</h2>
          </div>
          <div style={cardStyle}>
            <small style={{ color: '#718096' }}>Total a cobrar nesta rota</small>
            <h2 style={{ fontSize: 24, color: '#d94848', marginTop: 8 }}>{money(activeDebt)}</h2>
          </div>
        </section>

        <section style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 15 }}>
            <h3>Sequência de visitas</h3>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="new-sale" onClick={() => openRouteMap(activeVisits)} disabled={activeVisits.length === 0}>
                Abrir rota no mapa
              </button>
              <button style={smallButton} onClick={() => startEdit(activeRoute)}>Editar rota</button>
              <button style={{ ...smallButton, color: '#d94848', borderColor: '#f0b4b4' }} onClick={() => deleteRoute(activeRoute)}>
                Excluir rota
              </button>
            </div>
          </div>
          <p style={{ color: '#718096', marginBottom: 12 }}>
            Toque e segure um item para arrastar, ou use as setas ↑ ↓ para mudar a ordem.
          </p>

          {activeVisits.length === 0 ? (
            <p style={{ color: '#718096', padding: 18 }}>Nenhum cliente nesta rota.</p>
          ) : (
            activeVisits.map(({ visit, client }, index) => {
              const debt = debtOf(client.id);
              const done = visit.status === 'realizada';
              return (
                <div
                  key={client.id}
                  draggable
                  onDragStart={() => setDragId(client.id)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const from = activeVisits.findIndex((item) => item.client.id === dragId);
                    if (from >= 0) moveVisitTo(from, index);
                    setDragId('');
                  }}
                  style={{
                    borderTop: '1px solid #edf0f5',
                    padding: '15px 4px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 12,
                    flexWrap: 'wrap',
                    cursor: 'grab',
                    opacity: done ? 0.75 : 1,
                  }}
                >
                  <div style={{ flex: 1, minWidth: 180 }}>
                    <strong>
                      {index + 1}. {client.name}{' '}
                      {done && <span style={{ color: '#16834a', fontSize: 13 }}>✓ realizada</span>}
                    </strong>
                    <small style={{ display: 'block', color: '#718096', marginTop: 4 }}>
                      {[client.locality, client.city, client.address].filter(Boolean).join(' · ') || 'Endereço não informado'}
                    </small>
                    <small style={{ display: 'block', color: '#718096', marginTop: 4 }}>
                      {done && visit.doneAt
                        ? 'Visitado em ' + new Date(visit.doneAt).toLocaleString('pt-BR')
                        : 'Visita pendente'}
                    </small>
                    <strong style={{ color: debt > 0 ? '#d94848' : '#16834a', display: 'block', marginTop: 6 }}>
                      {debt > 0 ? money(debt) + ' a cobrar' : 'Em dia'}
                    </strong>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <button style={smallButton} title="Subir na ordem" onClick={() => moveVisit(index, -1)} disabled={index === 0}>↑</button>
                    <button style={smallButton} title="Descer na ordem" onClick={() => moveVisit(index, 1)} disabled={index === activeVisits.length - 1}>↓</button>
                    <button style={smallButton} onClick={() => toggleVisit(client.id)}>
                      {done ? 'Desfazer visita' : 'Confirmar visita'}
                    </button>
                    {debt > 0 && (
                      <button
                        style={{ ...smallButton, background: '#25D366', color: '#fff', borderColor: '#25D366' }}
                        onClick={() => chargeClient(client)}
                      >
                        Cobrar no WhatsApp
                      </button>
                    )}
                    {client.address?.trim() ? (
                      <button style={smallButton} onClick={() => openMap(client)}>Ver no mapa</button>
                    ) : null}
                    <button style={smallButton} onClick={() => openStatement(client.id)}>Ver extrato</button>
                  </div>
                </div>
              );
            })
          )}
        </section>
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // Vista: criar / editar rota
  // -------------------------------------------------------------------------
  if (view === 'form') {
    return (
      <div style={{ display: 'grid', gap: 20 }}>
        <header>
          <button style={smallButton} onClick={() => setView('list')}>← Voltar</button>
          <h1 style={{ fontSize: 27, color: '#172b4d', marginTop: 14 }}>
            {activeRouteId ? 'Editar rota' : 'Nova rota'}
          </h1>
          <p style={{ color: '#718096', marginTop: 7 }}>
            Dê um nome, escolha a cidade e selecione os clientes na ordem das visitas.
          </p>
        </header>

        <section style={cardStyle}>
          <h3 style={{ marginBottom: 15 }}>Dados da rota</h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 14 }}>
            <label>
              Nome da rota *
              <input style={inputStyle} value={routeName} onChange={(e) => setRouteName(e.target.value)} placeholder="Ex.: Centro — manhã" />
            </label>
            <label>
              Cidade
              <input
                style={inputStyle}
                value={routeCity}
                onChange={(e) => { setRouteCity(e.target.value); setCity(e.target.value); setLocality(''); }}
                placeholder="Ex.: Belém"
                list="nexora-route-cities"
              />
              <datalist id="nexora-route-cities">
                {[...new Set([...cities, ...routeCities])].map((item) => (
                  <option key={item} value={item} />
                ))}
              </datalist>
            </label>
            <label>
              Bairro / localidade
              <input
                style={inputStyle}
                value={routeLocality}
                onChange={(e) => { setRouteLocality(e.target.value); setLocality(e.target.value); }}
                placeholder="Ex.: Jurunas"
                list="nexora-route-localities"
              />
              <datalist id="nexora-route-localities">
                {[...new Set([...localities, ...routeLocalities])].map((item) => (
                  <option key={item} value={item} />
                ))}
              </datalist>
            </label>
            <label>
              Data (opcional)
              <input style={inputStyle} type="date" value={routeDate} onChange={(e) => setRouteDate(e.target.value)} />
            </label>
          </div>
        </section>

        <section style={cardStyle}>
          <h3 style={{ marginBottom: 15 }}>Filtrar clientes</h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 14 }}>
            <label>
              Cidade
              <select style={selectStyle} value={city} onChange={(e) => { setCity(e.target.value); setLocality(''); }}>
                <option value="">Todas as cidades</option>
                {cities.map((item) => <option key={item}>{item}</option>)}
              </select>
            </label>
            <label>
              Comunidade / bairro
              <select style={selectStyle} value={locality} onChange={(e) => setLocality(e.target.value)}>
                <option value="">Todas as comunidades</option>
                {localities.map((item) => <option key={item}>{item}</option>)}
              </select>
            </label>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 9, marginTop: 17, cursor: 'pointer' }}>
            <input type="checkbox" checked={onlyDebtors} onChange={(e) => setOnlyDebtors(e.target.checked)} />
            Mostrar somente clientes devedores
          </label>
        </section>

        <section style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 15 }}>
            <h3>Clientes para visita ({selected.length} selecionados)</h3>
            <span style={{ color: '#718096' }}>Total a cobrar: <strong style={{ color: '#d94848' }}>{money(totalPending)}</strong></span>
          </div>
          {filtered.length === 0 ? (
            <p style={{ color: '#718096', padding: 18 }}>
              Nenhum cliente encontrado com esses filtros. Cadastre cidade e comunidade no cadastro de clientes para utilizar os filtros.
            </p>
          ) : (
            filtered.map((client) => {
              const debt = debtOf(client.id);
              return (
                <div key={client.id} style={{ borderTop: '1px solid #edf0f5', padding: '15px 4px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 12, flex: 1, minWidth: 180, cursor: 'pointer' }}>
                    <input type="checkbox" checked={selected.includes(client.id)} onChange={() => toggleClient(client.id)} />
                    <span>
                      <strong>{client.name}</strong>
                      <small style={{ display: 'block', color: '#718096', marginTop: 4 }}>
                        {[client.locality, client.city, client.address].filter(Boolean).join(' · ') || 'Endereço não informado'}
                      </small>
                    </span>
                  </label>
                  <strong style={{ color: debt > 0 ? '#d94848' : '#16834a' }}>{debt > 0 ? money(debt) : 'Em dia'}</strong>
                </div>
              );
            })
          )}
        </section>

        <section style={cardStyle}>
          <h3>Sequência de visitas</h3>
          {selectedClients.length === 0 ? (
            <p style={{ color: '#718096', marginTop: 10 }}>Selecione clientes acima para montar sua lista de visitas.</p>
          ) : (
            <ol style={{ paddingLeft: 22, marginTop: 12 }}>
              {selectedClients.map((client, index) => (
                <li key={client.id} style={{ padding: '7px 0' }}>
                  <strong>{index + 1}. {client.name}</strong>
                  <small style={{ display: 'block', color: '#718096' }}>{client.address || 'Endereço não informado'}</small>
                </li>
              ))}
            </ol>
          )}
          <small style={{ display: 'block', color: '#718096', marginTop: 12 }}>
            A ordem segue a seleção. Depois de salvar, você pode mudar a ordem com as setas ou arrastando.
          </small>
          <button className="new-sale" style={{ marginTop: 16 }} onClick={saveRoute}>
            {activeRouteId ? 'Salvar alterações da rota' : 'Salvar rota'}
          </button>
        </section>
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // Vista: lista de rotas salvas
  // -------------------------------------------------------------------------
  return (
    <div style={{ display: 'grid', gap: 20 }}>
      <header>
        <h1 style={{ fontSize: 27, color: '#172b4d' }}>Rotas e Cobranças</h1>
        <p style={{ color: '#718096', marginTop: 7 }}>
          Organize suas visitas, acompanhe os clientes com valores pendentes e cobre pelo WhatsApp.
        </p>
      </header>

      <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14 }}>
        <div style={cardStyle}>
          <small style={{ color: '#718096' }}>Rotas salvas</small>
          <h2 style={{ fontSize: 27, marginTop: 8 }}>{routes.length}</h2>
        </div>
        <div style={cardStyle}>
          <small style={{ color: '#718096' }}>Clientes encontrados</small>
          <h2 style={{ fontSize: 27, marginTop: 8 }}>{filtered.length}</h2>
        </div>
        <div style={cardStyle}>
          <small style={{ color: '#718096' }}>Total a cobrar</small>
          <h2 style={{ fontSize: 24, color: '#d94848', marginTop: 8 }}>{money(totalPending)}</h2>
        </div>
        <div style={cardStyle}>
          <small style={{ color: '#718096' }}>Visitas selecionadas</small>
          <h2 style={{ fontSize: 27, marginTop: 8 }}>{selected.length}</h2>
        </div>
      </section>

      <section style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <h3>Suas rotas</h3>
          <button className="new-sale" onClick={() => startCreate()}>+ Nova rota</button>
        </div>
        {routes.length === 0 ? (
          <p style={{ color: '#718096', marginTop: 14 }}>
            Você ainda não tem rotas salvas. Toque em “Nova rota”, escolha a cidade e selecione os clientes para visitar.
          </p>
        ) : (
          routes.map((route) => {
            const done = route.visits.filter((v) => v.status === 'realizada').length;
            const routeDebt = route.visits.reduce((sum, v) => sum + debtOf(v.clientId), 0);
            return (
              <div key={route.id} style={{ borderTop: '1px solid #edf0f5', padding: '15px 4px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: 180 }}>
                  <strong>{route.name}</strong>
                  <small style={{ display: 'block', color: '#718096', marginTop: 4 }}>
                    {[route.locality, route.city].filter(Boolean).join(' · ') || 'Sem cidade informada'}
                    {route.date ? ` · ${new Date(route.date + 'T12:00:00').toLocaleDateString('pt-BR')}` : ''}
                  </small>
                  <small style={{ display: 'block', color: '#718096', marginTop: 4 }}>
                    {route.visits.length} visita(s) · {done} realizada(s) · {route.visits.length - done} pendente(s)
                  </small>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <strong style={{ color: routeDebt > 0 ? '#d94848' : '#16834a' }}>
                    {routeDebt > 0 ? money(routeDebt) : 'Em dia'}
                  </strong>
                  <div style={{ marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    <button
                      className="new-sale"
                      style={{ padding: '8px 14px' }}
                      onClick={() => { setActiveRouteId(route.id); setView('detail'); }}
                    >
                      Abrir rota
                    </button>
                    <button style={smallButton} onClick={() => startEdit(route)}>Editar</button>
                    <button style={{ ...smallButton, color: '#d94848', borderColor: '#f0b4b4' }} onClick={() => deleteRoute(route)}>
                      Excluir
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </section>

      <section style={cardStyle}>
        <h3 style={{ marginBottom: 15 }}>Filtrar clientes</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 14 }}>
          <label>
            Cidade
            <select style={selectStyle} value={city} onChange={(e) => { setCity(e.target.value); setLocality(''); }}>
              <option value="">Todas as cidades</option>
              {cities.map((item) => <option key={item}>{item}</option>)}
            </select>
          </label>
          <label>
            Comunidade / bairro
            <select style={selectStyle} value={locality} onChange={(e) => setLocality(e.target.value)}>
              <option value="">Todas as comunidades</option>
              {localities.map((item) => <option key={item}>{item}</option>)}
            </select>
          </label>
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 9, marginTop: 17, cursor: 'pointer' }}>
          <input type="checkbox" checked={onlyDebtors} onChange={(e) => setOnlyDebtors(e.target.checked)} />
          Mostrar somente clientes devedores
        </label>
      </section>

      <section style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 15 }}>
          <h3>Clientes para visita</h3>
          <button className="new-sale" onClick={() => startCreate(true)} disabled={clients.length === 0}>
            Montar rota com a seleção
          </button>
        </div>
        <p style={{ color: '#718096', marginBottom: 12 }}>
          Selecione clientes abaixo e toque em “Montar rota” para criar uma rota salva com eles.
        </p>
        {filtered.length === 0 ? (
          <p style={{ color: '#718096', padding: 18 }}>
            Nenhum cliente encontrado com esses filtros. Cadastre cidade e comunidade no cadastro de clientes para utilizar os filtros.
          </p>
        ) : (
          filtered.map((client) => {
            const debt = debtOf(client.id);
            return (
              <div key={client.id} style={{ borderTop: '1px solid #edf0f5', padding: '15px 4px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 12, flex: 1, minWidth: 180, cursor: 'pointer' }}>
                  <input type="checkbox" checked={selected.includes(client.id)} onChange={() => toggleClient(client.id)} />
                  <span>
                    <strong>{client.name}</strong>
                    <small style={{ display: 'block', color: '#718096', marginTop: 4 }}>
                      {[client.locality, client.city, client.address].filter(Boolean).join(' · ') || 'Endereço não informado'}
                    </small>
                  </span>
                </label>
                <div style={{ textAlign: 'right' }}>
                  <strong style={{ color: debt > 0 ? '#d94848' : '#16834a' }}>{debt > 0 ? money(debt) : 'Em dia'}</strong>
                  <div>
                    {client.address?.trim() ? (
                      <button onClick={() => openMap(client)} style={{ marginTop: 6, cursor: 'pointer' }}>Ver no mapa</button>
                    ) : (
                      <small style={{ display: 'block', color: '#9a6b28' }}>Sem endereço para navegação</small>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </section>
    </div>
  );
}

export default Routes;
