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
import { showToast } from './components/Toast';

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
      showToast('Dê um nome para a rota, por exemplo: "Centro — manhã".', 'error');
      return;
    }
    if (selected.length === 0) {
      showToast('Selecione pelo menos um cliente para a rota.', 'error');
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
      showToast('Nenhum cliente desta rota tem endereço cadastrado.', 'error');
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
      showToast(`${client.name} não tem saldo em aberto.`, 'error');
      return;
    }
    const url = whatsappUrl(client.phone, billingMessage(client.name, debt));
    if (!url) {
      showToast(`${client.name} não tem telefone cadastrado. Cadastre o telefone em Clientes para cobrar pelo WhatsApp.`, 'error');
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
      <div className="nx-page">
        <header>
          <button className="nx-btn nx-btn-ghost nx-btn-sm" onClick={() => setView('list')}>
            ← Todas as rotas
          </button>
          <h2 className="nx-page-title">{activeRoute.name}</h2>
          <p className="nx-page-sub">
            {[activeRoute.locality, activeRoute.city].filter(Boolean).join(' · ') || 'Sem cidade informada'}
            {activeRoute.date
              ? ` · ${new Date(activeRoute.date + 'T12:00:00').toLocaleDateString('pt-BR')}`
              : ''}
          </p>
        </header>

        <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 14 }}>
          <div className="nx-section">
            <small className="nx-muted">Visitas</small>
            <div className="nx-strong">{activeVisits.length}</div>
          </div>
          <div className="nx-section">
            <small className="nx-muted">Realizadas</small>
            <div className="nx-strong">{activeDone}</div>
          </div>
          <div className="nx-section">
            <small className="nx-muted">Pendentes</small>
            <div className="nx-strong">{activeVisits.length - activeDone}</div>
          </div>
          <div className="nx-section">
            <small className="nx-muted">Total a cobrar nesta rota</small>
            <div className="nx-strong">{money(activeDebt)}</div>
          </div>
        </section>

        <section className="nx-section">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <h3 className="nx-section-title">Sequência de visitas</h3>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="nx-btn nx-btn-primary nx-btn-sm" onClick={() => openRouteMap(activeVisits)} disabled={activeVisits.length === 0}>
                Abrir rota no mapa
              </button>
              <button className="nx-btn nx-btn-ghost nx-btn-sm" onClick={() => startEdit(activeRoute)}>Editar rota</button>
              <button className="nx-btn nx-btn-danger nx-btn-sm" onClick={() => deleteRoute(activeRoute)}>
                Excluir rota
              </button>
            </div>
          </div>
          <p className="nx-info-box">
            Toque e segure um item para arrastar, ou use as setas ↑ ↓ para mudar a ordem.
          </p>

          {activeVisits.length === 0 ? (
            <p className="nx-muted">Nenhum cliente nesta rota.</p>
          ) : (
            <div className="nx-list">
              {activeVisits.map(({ visit, client }, index) => {
                const debt = debtOf(client.id);
                const done = visit.status === 'realizada';
                return (
                  <div
                    key={client.id}
                    className="nx-list-item"
                    draggable
                    onDragStart={() => setDragId(client.id)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const from = activeVisits.findIndex((item) => item.client.id === dragId);
                      if (from >= 0) moveVisitTo(from, index);
                      setDragId('');
                    }}
                    style={{ cursor: 'grab', opacity: done ? 0.75 : 1 }}
                  >
                    <div style={{ flex: 1, minWidth: 180 }}>
                      <strong>
                        {index + 1}. {client.name}{' '}
                      </strong>
                      {done ? (
                        <span className="nx-badge nx-badge--success">✓ realizada</span>
                      ) : (
                        <span className="nx-badge nx-badge--warning">pendente</span>
                      )}
                      <small className="nx-muted" style={{ display: 'block' }}>
                        {[client.locality, client.city, client.address].filter(Boolean).join(' · ') || 'Endereço não informado'}
                      </small>
                      <small className="nx-muted" style={{ display: 'block' }}>
                        {done && visit.doneAt
                          ? 'Visitado em ' + new Date(visit.doneAt).toLocaleString('pt-BR')
                          : 'Visita pendente'}
                      </small>
                      {debt > 0 ? (
                        <span className="nx-badge nx-badge--danger">{money(debt)} a cobrar</span>
                      ) : (
                        <span className="nx-badge nx-badge--success">Em dia</span>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      <button className="nx-btn nx-btn-ghost nx-btn-sm" title="Subir na ordem" onClick={() => moveVisit(index, -1)} disabled={index === 0}>↑</button>
                      <button className="nx-btn nx-btn-ghost nx-btn-sm" title="Descer na ordem" onClick={() => moveVisit(index, 1)} disabled={index === activeVisits.length - 1}>↓</button>
                      <button className="nx-btn nx-btn-ghost nx-btn-sm" onClick={() => toggleVisit(client.id)}>
                        {done ? 'Desfazer visita' : 'Confirmar visita'}
                      </button>
                      {debt > 0 && (
                        <button
                          className="nx-btn nx-btn-whatsapp nx-btn-sm"
                          onClick={() => chargeClient(client)}
                        >
                          Cobrar no WhatsApp
                        </button>
                      )}
                      {client.address?.trim() ? (
                        <button className="nx-btn nx-btn-ghost nx-btn-sm" onClick={() => openMap(client)}>Ver no mapa</button>
                      ) : null}
                      <button className="nx-btn nx-btn-ghost nx-btn-sm" onClick={() => openStatement(client.id)}>Ver extrato</button>
                    </div>
                  </div>
                );
              })}
            </div>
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
      <div className="nx-page">
        <header>
          <button className="nx-btn nx-btn-ghost nx-btn-sm" onClick={() => setView('list')}>← Voltar</button>
          <h2 className="nx-page-title">
            {activeRouteId ? 'Editar rota' : 'Nova rota'}
          </h2>
          <p className="nx-page-sub">
            Dê um nome, escolha a cidade e selecione os clientes na ordem das visitas.
          </p>
        </header>

        <section className="nx-section">
          <h3 className="nx-section-title">Dados da rota</h3>
          <div className="nx-form-grid">
            <div>
              <label className="nx-label" htmlFor="route-name">Nome da rota *</label>
              <input id="route-name" className="nx-input" value={routeName} onChange={(e) => setRouteName(e.target.value)} placeholder="Ex.: Centro — manhã" />
            </div>
            <div>
              <label className="nx-label" htmlFor="route-city">Cidade</label>
              <input
                id="route-city"
                className="nx-input"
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
            </div>
            <div>
              <label className="nx-label" htmlFor="route-locality">Bairro / localidade</label>
              <input
                id="route-locality"
                className="nx-input"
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
            </div>
            <div>
              <label className="nx-label" htmlFor="route-date">Data (opcional)</label>
              <input id="route-date" className="nx-input" type="date" value={routeDate} onChange={(e) => setRouteDate(e.target.value)} />
            </div>
          </div>
        </section>

        <section className="nx-section">
          <h3 className="nx-section-title">Filtrar clientes</h3>
          <div className="nx-form-grid">
            <div>
              <label className="nx-label" htmlFor="route-filter-city">Cidade</label>
              <select id="route-filter-city" className="nx-input" value={city} onChange={(e) => { setCity(e.target.value); setLocality(''); }}>
                <option value="">Todas as cidades</option>
                {cities.map((item) => <option key={item}>{item}</option>)}
              </select>
            </div>
            <div>
              <label className="nx-label" htmlFor="route-filter-locality">Comunidade / bairro</label>
              <select id="route-filter-locality" className="nx-input" value={locality} onChange={(e) => setLocality(e.target.value)}>
                <option value="">Todas as comunidades</option>
                {localities.map((item) => <option key={item}>{item}</option>)}
              </select>
            </div>
          </div>
          <label className="nx-label" style={{ display: 'flex', alignItems: 'center', gap: 9, cursor: 'pointer' }}>
            <input type="checkbox" checked={onlyDebtors} onChange={(e) => setOnlyDebtors(e.target.checked)} />
            Mostrar somente clientes devedores
          </label>
        </section>

        <section className="nx-section">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <h3 className="nx-section-title">Clientes para visita ({selected.length} selecionados)</h3>
            <span className="nx-muted">Total a cobrar: <span className="nx-strong">{money(totalPending)}</span></span>
          </div>
          {filtered.length === 0 ? (
            <p className="nx-alert-box nx-alert-box--warning">
              Nenhum cliente encontrado com esses filtros. Cadastre cidade e comunidade no cadastro de clientes para utilizar os filtros.
            </p>
          ) : (
            <div className="nx-list">
              {filtered.map((client) => {
                const debt = debtOf(client.id);
                return (
                  <div key={client.id} className="nx-list-item">
                    <label style={{ display: 'flex', alignItems: 'center', gap: 12, flex: 1, minWidth: 180, cursor: 'pointer' }}>
                      <input type="checkbox" checked={selected.includes(client.id)} onChange={() => toggleClient(client.id)} />
                      <span>
                        <strong>{client.name}</strong>
                        <small className="nx-muted" style={{ display: 'block' }}>
                          {[client.locality, client.city, client.address].filter(Boolean).join(' · ') || 'Endereço não informado'}
                        </small>
                      </span>
                    </label>
                    {debt > 0 ? (
                      <span className="nx-badge nx-badge--danger">{money(debt)}</span>
                    ) : (
                      <span className="nx-badge nx-badge--success">Em dia</span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="nx-section">
          <h3 className="nx-section-title">Sequência de visitas</h3>
          {selectedClients.length === 0 ? (
            <p className="nx-muted">Selecione clientes acima para montar sua lista de visitas.</p>
          ) : (
            <div className="nx-list">
              {selectedClients.map((client, index) => (
                <div key={client.id} className="nx-list-item">
                  <div style={{ flex: 1, minWidth: 180 }}>
                    <strong>{index + 1}. {client.name}</strong>
                    <small className="nx-muted" style={{ display: 'block' }}>{client.address || 'Endereço não informado'}</small>
                  </div>
                </div>
              ))}
            </div>
          )}
          <p className="nx-info-box">
            A ordem segue a seleção. Depois de salvar, você pode mudar a ordem com as setas ou arrastando.
          </p>
          <button className="nx-btn nx-btn-primary" onClick={saveRoute}>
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
    <div className="nx-page">
      <header>
        <h2 className="nx-page-title">Rotas e Cobranças</h2>
        <p className="nx-page-sub">
          Organize suas visitas, acompanhe os clientes com valores pendentes e cobre pelo WhatsApp.
        </p>
      </header>

      <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14 }}>
        <div className="nx-section">
          <small className="nx-muted">Rotas salvas</small>
          <div className="nx-strong">{routes.length}</div>
        </div>
        <div className="nx-section">
          <small className="nx-muted">Clientes encontrados</small>
          <div className="nx-strong">{filtered.length}</div>
        </div>
        <div className="nx-section">
          <small className="nx-muted">Total a cobrar</small>
          <div className="nx-strong">{money(totalPending)}</div>
        </div>
        <div className="nx-section">
          <small className="nx-muted">Visitas selecionadas</small>
          <div className="nx-strong">{selected.length}</div>
        </div>
      </section>

      <section className="nx-section">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <h3 className="nx-section-title">Suas rotas</h3>
          <button className="nx-btn nx-btn-primary" onClick={() => startCreate()}>+ Nova rota</button>
        </div>
        {routes.length === 0 ? (
          <p className="nx-muted">
            Você ainda não tem rotas salvas. Toque em “Nova rota”, escolha a cidade e selecione os clientes para visitar.
          </p>
        ) : (
          <div className="nx-list">
            {routes.map((route) => {
              const done = route.visits.filter((v) => v.status === 'realizada').length;
              const routeDebt = route.visits.reduce((sum, v) => sum + debtOf(v.clientId), 0);
              return (
                <div key={route.id} className="nx-list-item">
                  <div style={{ flex: 1, minWidth: 180 }}>
                    <strong>{route.name}</strong>
                    <small className="nx-muted" style={{ display: 'block' }}>
                      {[route.locality, route.city].filter(Boolean).join(' · ') || 'Sem cidade informada'}
                      {route.date ? ` · ${new Date(route.date + 'T12:00:00').toLocaleDateString('pt-BR')}` : ''}
                    </small>
                    <small className="nx-muted" style={{ display: 'block' }}>
                      {route.visits.length} visita(s) · {done} realizada(s) · {route.visits.length - done} pendente(s)
                    </small>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    {routeDebt > 0 ? (
                      <span className="nx-badge nx-badge--danger">{money(routeDebt)}</span>
                    ) : (
                      <span className="nx-badge nx-badge--success">Em dia</span>
                    )}
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                      <button
                        className="nx-btn nx-btn-primary nx-btn-sm"
                        onClick={() => { setActiveRouteId(route.id); setView('detail'); }}
                      >
                        Abrir rota
                      </button>
                      <button className="nx-btn nx-btn-ghost nx-btn-sm" onClick={() => startEdit(route)}>Editar</button>
                      <button className="nx-btn nx-btn-danger nx-btn-sm" onClick={() => deleteRoute(route)}>
                        Excluir
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="nx-section">
        <h3 className="nx-section-title">Filtrar clientes</h3>
        <div className="nx-form-grid">
          <div>
            <label className="nx-label" htmlFor="routes-filter-city">Cidade</label>
            <select id="routes-filter-city" className="nx-input" value={city} onChange={(e) => { setCity(e.target.value); setLocality(''); }}>
              <option value="">Todas as cidades</option>
              {cities.map((item) => <option key={item}>{item}</option>)}
            </select>
          </div>
          <div>
            <label className="nx-label" htmlFor="routes-filter-locality">Comunidade / bairro</label>
            <select id="routes-filter-locality" className="nx-input" value={locality} onChange={(e) => setLocality(e.target.value)}>
              <option value="">Todas as comunidades</option>
              {localities.map((item) => <option key={item}>{item}</option>)}
            </select>
          </div>
        </div>
        <label className="nx-label" style={{ display: 'flex', alignItems: 'center', gap: 9, cursor: 'pointer' }}>
          <input type="checkbox" checked={onlyDebtors} onChange={(e) => setOnlyDebtors(e.target.checked)} />
          Mostrar somente clientes devedores
        </label>
      </section>

      <section className="nx-section">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <h3 className="nx-section-title">Clientes para visita</h3>
          <button className="nx-btn nx-btn-primary" onClick={() => startCreate(true)} disabled={clients.length === 0}>
            Montar rota com a seleção
          </button>
        </div>
        <p className="nx-info-box">
          Selecione clientes abaixo e toque em “Montar rota” para criar uma rota salva com eles.
        </p>
        {filtered.length === 0 ? (
          <p className="nx-alert-box nx-alert-box--warning">
            Nenhum cliente encontrado com esses filtros. Cadastre cidade e comunidade no cadastro de clientes para utilizar os filtros.
          </p>
        ) : (
          <div className="nx-list">
            {filtered.map((client) => {
              const debt = debtOf(client.id);
              return (
                <div key={client.id} className="nx-list-item">
                  <label style={{ display: 'flex', alignItems: 'center', gap: 12, flex: 1, minWidth: 180, cursor: 'pointer' }}>
                    <input type="checkbox" checked={selected.includes(client.id)} onChange={() => toggleClient(client.id)} />
                    <span>
                      <strong>{client.name}</strong>
                      <small className="nx-muted" style={{ display: 'block' }}>
                        {[client.locality, client.city, client.address].filter(Boolean).join(' · ') || 'Endereço não informado'}
                      </small>
                    </span>
                  </label>
                  <div style={{ textAlign: 'right' }}>
                    {debt > 0 ? (
                      <span className="nx-badge nx-badge--danger">{money(debt)}</span>
                    ) : (
                      <span className="nx-badge nx-badge--success">Em dia</span>
                    )}
                    <div>
                      {client.address?.trim() ? (
                        <button className="nx-btn nx-btn-ghost nx-btn-sm" onClick={() => openMap(client)}>Ver no mapa</button>
                      ) : (
                        <span className="nx-badge nx-badge--warning">Sem endereço para navegação</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

export default Routes;
