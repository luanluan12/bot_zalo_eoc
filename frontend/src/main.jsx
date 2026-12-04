import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity, ArrowDownToLine, ArrowUpRight, BarChart3, Bot, Check, CircleHelp,
  ClipboardList, Coffee, Heart, LoaderCircle, LogOut, Menu, MessageCircle, MoreHorizontal,
  PackageCheck, RefreshCw, Salad, Search, ShieldCheck, Sparkles,
  Trash2, Utensils, Users, X, LayoutDashboard,
} from 'lucide-react';
import './style.css';

const initialState = { status: 'disconnected', qr: null, account: null, groupIds: [], groups: [], error: null, lastEvent: null };
const api = async (url, options) => {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Có lỗi xảy ra. Vui lòng thử lại.');
  return data;
};
const fmtDate = (value) => value ? new Intl.DateTimeFormat('vi-VN', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' }).format(new Date(`${value}T00:00:00`)) : '';
const initials = (name = '') => name.split(/\s+/).filter(Boolean).slice(-2).map((part) => part[0]?.toUpperCase()).join('') || '??';

function App() {
  const [authenticated, setAuthenticated] = useState(null);
  const [loginError, setLoginError] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [bot, setBot] = useState(initialState);
  const [ordersData, setOrdersData] = useState({ date: '', orders: [], totals: [] });
  const [busy, setBusy] = useState('');
  const [toast, setToast] = useState('');
  const [query, setQuery] = useState('');
  const [mobileNav, setMobileNav] = useState(false);
  const [page, setPage] = useState('dashboard');

  useEffect(() => {
    api('/api/auth').then(result => setAuthenticated(result.authenticated)).catch(() => setAuthenticated(false));
  }, []);

  const login = async (event) => {
    event.preventDefault();
    setLoginBusy(true);
    setLoginError('');
    try {
      await api('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
      setAuthenticated(true);
      setPassword('');
    } catch (error) { setLoginError(error.message); }
    finally { setLoginBusy(false); }
  };

  const logout = async () => {
    await api('/api/logout', { method: 'POST' });
    setAuthenticated(false);
  };

  const refreshOrders = useCallback(async () => setOrdersData(await api('/api/orders')), []);
  const refreshBotStatus = useCallback(async () => {
    const status = await api('/api/status');
    setBot(status);
    return status;
  }, []);
  const refreshGroups = useCallback(async () => {
    const { groups } = await api('/api/groups');
    setBot((value) => ({ ...value, groups }));
    return groups;
  }, []);

  useEffect(() => {
    if (!authenticated) return undefined;
    refreshBotStatus().catch(() => {});
    refreshOrders().catch(() => {});
    const events = new EventSource('/api/events');
    events.onmessage = (event) => {
      const next = JSON.parse(event.data);
      setBot(next);
      if (next.status === 'running') refreshOrders().catch(() => {});
    };
    const statusTimer = setInterval(() => refreshBotStatus().catch(() => {}), 2000);
    const timer = setInterval(() => refreshOrders().catch(() => {}), 12000);
    return () => { events.close(); clearInterval(statusTimer); clearInterval(timer); };
  }, [refreshBotStatus, refreshOrders, authenticated]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(''), 3200);
    return () => clearTimeout(timer);
  }, [toast]);

  const itemsTotal = useMemo(() => ordersData.totals.reduce((sum, row) => sum + row.quantity, 0), [ordersData]);
  const uniqueItemCount = useMemo(() => new Set(ordersData.totals.map((row) => row.item.toLocaleLowerCase('vi'))).size, [ordersData]);
  const visibleOrders = useMemo(() => {
    const term = query.trim().toLocaleLowerCase('vi');
    if (!term) return ordersData.orders;
    return ordersData.orders.filter((row) => [row.groupName, row.department, row.room, row.senderName, row.item].join(' ').toLocaleLowerCase('vi').includes(term));
  }, [ordersData, query]);

  const runAction = async (name, operation, success) => {
    setBusy(name);
    try { const result = await operation(); if (success) setToast(typeof success === 'function' ? success(result) : success); return result; }
    catch (error) { setToast(error.message); return null; }
    finally { setBusy(''); }
  };

  const startBot = () => runAction('start', async () => {
    const state = await api('/api/start', { method: 'POST' });
    setBot(state);
    return state;
  });
  const connectZalo = () => runAction('connect', async () => {
    const result = await api('/api/connect', { method: 'POST' });
    if (result.state) setBot(result.state);
    await refreshBotStatus().catch(() => {});
    return result;
  });
  const stopBot = () => runAction('stop', () => api('/api/stop', { method: 'POST' }).then((state) => { setBot(state); return state; }), 'Bot đã dừng; tài khoản Zalo vẫn kết nối.');
  const deleteOrder = (order) => {
    if (!window.confirm(`Xóa đơn ${order.item} × ${order.quantity} của ${order.senderName}?`)) return;
    runAction('delete-order', async () => {
      await api('/api/orders/delete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messageId: order.messageId }) });
      await refreshOrders();
      return order;
    }, (deleted) => `Đã xóa đơn ${deleted.item} của ${deleted.senderName}.`);
  };
  const disconnectZalo = () => {
    if (!window.confirm('Ngắt kết nối và xóa phiên Zalo đã lưu? Bạn có thể kết nối lại bất cứ lúc nào.')) return;
    runAction('disconnect', () => api('/api/disconnect', { method: 'POST' }).then((state) => { setBot(state); return state; }), 'Đã ngắt kết nối Zalo.');
  };
  const switchAccount = () => {
    if (!window.confirm('Chuyển tài khoản sẽ dừng bot nếu đang chạy và xóa phiên Zalo hiện tại. Sau đó mã QR mới sẽ hiện để bạn đăng nhập tài khoản khác. Dữ liệu đơn và nhóm đã chọn vẫn được giữ. Tiếp tục?')) return;
    runAction('switch-account', async () => {
      const disconnected = await api('/api/disconnect', { method: 'POST' });
      setBot(disconnected);
      const connection = await api('/api/connect', { method: 'POST' });
      if (connection.state) setBot(connection.state);
      await refreshBotStatus().catch(() => {});
      return connection;
    }, 'Đã xóa phiên cũ. Quét mã QR để đăng nhập tài khoản mới.');
  };
  const selectGroups = (groupIds) => {
    runAction('group', async () => {
      const result = await api('/api/group', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ groupIds }) });
      setBot((value) => ({ ...value, groupIds: result.groupIds }));
      return result;
    }, (result) => `Đã lưu ${result.groupIds.length} nhóm nhận đơn.`);
  };
  const exportExcel = () => runAction('export', async () => {
    const response = await fetch('/api/export', { method: 'POST' });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || 'Không thể tải báo cáo Excel.');
    }
    const blob = await response.blob();
    const filename = response.headers.get('content-disposition')?.match(/filename="?([^";]+)"?/i)?.[1] || 'don-hang.xlsx';
    const downloadUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = downloadUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
    return { filename, count: response.headers.get('x-export-count') || 0, unrecordedCount: response.headers.get('x-export-unrecorded-count') || 0 };
  }, result => `Đã tải ${result.filename} · ${result.count} dòng đơn · ${result.unrecordedCount} tin chưa được thả tim.`);

  const isRunning = bot.status === 'running';
  const isBusy = ['connecting', 'qr'].includes(bot.status);
  const stateLabel = isRunning ? 'Đang hoạt động' : bot.status === 'error' ? 'Kết nối lỗi' : bot.status === 'connected' ? 'Đã đăng nhập' : bot.status === 'qr' ? (bot.lastEvent?.startsWith('Đã quét QR') ? 'Đang xác nhận QR' : 'Chưa đăng nhập') : isBusy ? 'Đang kết nối' : 'Chưa đăng nhập';
  const pageTitles = { dashboard: 'Dashboard', bot: 'Bot Zalo', stats: 'Thống kê' };
  const navigate = (next) => { setPage(next); setMobileNav(false); };

  if (authenticated === null) return <div className="login-wall"><div className="login-card"><img src="/eoc-logo-latest.png" alt="EOC Việt Nam"/><span className="login-loader"/>Đang kiểm tra phiên đăng nhập…</div></div>;
  if (!authenticated) return <div className="login-wall"><form className="login-card" onSubmit={login}><img src="/eoc-logo-latest.png" alt="EOC Việt Nam"/><h1>Đăng nhập Admin</h1><p>Đăng nhập để quản lý bot và dữ liệu đặt món.</p><label>Tài khoản<input autoComplete="username" value={username} onChange={event => setUsername(event.target.value)} required/></label><label>Mật khẩu<input type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} required/></label>{loginError && <div className="login-error">{loginError}</div>}<button className="btn btn-orange" type="submit" disabled={loginBusy}>{loginBusy ? 'Đang đăng nhập…' : 'Đăng nhập'}</button></form></div>;

  return (
    <div className="app-shell min-h-screen bg-[#f6f7f9] text-slate-800">
      <aside className={`sidebar ${mobileNav ? 'sidebar-open' : ''}`}>
        <div className="brand-lockup">
          <img src="/eoc-logo-latest.png" alt="EOC Việt Nam" />
          <button className="icon-button mobile-close" onClick={() => setMobileNav(false)} aria-label="Đóng menu"><X size={18}/></button>
        </div>
        <div className="nav-section-label">MENU CHÍNH</div>
        <button onClick={() => navigate('dashboard')} className={`nav-link ${page === 'dashboard' ? 'nav-link-active' : ''}`}><span className="nav-icon"><LayoutDashboard size={19}/></span><span>Dashboard</span>{page === 'dashboard' && <span className="nav-active-line"/>}</button>
        <button onClick={() => navigate('bot')} className={`nav-link ${page === 'bot' ? 'nav-link-active' : ''}`}><span className="nav-icon"><Bot size={19}/></span><span>Bot Zalo</span>{page === 'bot' && <span className="nav-active-line"/>}</button>
        <button onClick={() => navigate('stats')} className={`nav-link ${page === 'stats' ? 'nav-link-active' : ''}`}><span className="nav-icon"><BarChart3 size={19}/></span><span>Thống kê</span>{page === 'stats' && <span className="nav-active-line"/>}</button>
        <div className="sidebar-group-label">TỔNG QUAN HÔM NAY</div>
        <div className="nav-link nav-link-static"><span className="nav-icon"><Utensils size={18}/></span><span>Dòng đặt món</span><span className="nav-count">{ordersData.orders.length}</span></div>
        <div className="nav-link nav-link-static"><span className="nav-icon"><PackageCheck size={18}/></span><span>Tổng số phần</span><span className="nav-count">{itemsTotal}</span></div>
        <div className="sidebar-spacer" />
        <div className="sidebar-tip"><div className="tip-icon"><Sparkles size={16}/></div><b>Mẹo đặt món</b><p>Mỗi món một dòng theo mẫu 5 trường để bot nhận diện chính xác.</p><div className="tip-format">Khoa · Phòng · Tên · Món · SL</div></div>
        <div className="sidebar-footer"><div className="avatar avatar-orange">EO</div><div className="footer-user"><b>Admin</b><span>Quản lý đặt món</span></div><button className="icon-button" onClick={logout} title="Đăng xuất" aria-label="Đăng xuất"><X size={17}/></button></div>
      </aside>

      {mobileNav && <button className="nav-scrim" aria-label="Đóng menu" onClick={() => setMobileNav(false)} />}

      <main className="main-panel">
        <header className="topbar">
          <button className="icon-button mobile-menu" onClick={() => setMobileNav(true)} aria-label="Mở menu"><Menu size={19}/></button>
          <div className="breadcrumbs"><span>EOC Order Desk</span><span className="crumb-slash">/</span><b>{pageTitles[page]}</b></div>
          <div className="topbar-actions"><div className="today-chip"><span className="today-dot"/>{fmtDate(ordersData.date)}</div></div>
        </header>

        <div className="page-content">
          <section className="welcome-row">
            <div><h1>{pageTitles[page]}<span className="title-period">.</span></h1></div>
          </section>

          {page === 'bot' && <section className="bot-card bot-page-card">
            <div className="bot-card-main">
              <div className={`bot-orb ${isRunning ? 'orb-running' : isBusy ? 'orb-busy' : bot.status === 'error' ? 'orb-error' : ''}`}><Activity size={19}/><span/></div>
              <div className="bot-text"><div className="bot-title-line"><h2>Kết nối Zalo</h2>{bot.account && bot.status !== 'qr' && <span className="zalo-account-name" title="Tài khoản Zalo đang kết nối">{bot.account}</span>}<span className={`status-pill ${isRunning || bot.status === 'connected' ? 'status-green' : isBusy ? 'status-amber' : bot.status === 'error' ? 'status-red' : 'status-gray'}`}><i/>{stateLabel}</span></div><p>{isRunning ? 'Bot đang theo dõi tin nhắn trong nhóm đã chọn.' : bot.status === 'connected' ? 'Tài khoản đã đăng nhập. Bấm Chạy bot để bắt đầu nhận đơn.' : bot.status === 'error' ? bot.error || 'Kết nối bị gián đoạn. Hãy thử kết nối lại.' : bot.status === 'qr' ? (bot.lastEvent?.startsWith('Đã quét QR') ? 'Đang xác nhận đăng nhập với Zalo…' : 'Chưa đăng nhập. Hãy quét mã QR để kết nối tài khoản.') : bot.status === 'connecting' ? 'Đang kết nối tài khoản Zalo…' : 'Chưa đăng nhập. Bấm Kết nối Zalo để bắt đầu.'}</p></div>
              <div className="bot-controls">{isRunning ? <><button className="btn btn-stop" onClick={stopBot} disabled={busy === 'stop'}>{busy === 'stop' ? <LoaderCircle size={15} className="spin"/> : <span className="stop-square"/>} Dừng bot</button><button className="btn btn-disconnect" onClick={disconnectZalo} disabled={busy === 'disconnect' || busy === 'stop' || busy === 'switch-account'}>{busy === 'disconnect' ? <LoaderCircle size={15} className="spin"/> : <LogOut size={15}/>} Ngắt kết nối Zalo</button></> : bot.status === 'connected' ? <button className="btn btn-dark" onClick={startBot} disabled={busy === 'start' || busy === 'switch-account'}>{busy === 'start' ? <LoaderCircle size={15} className="spin"/> : <ArrowUpRight size={16}/>} {busy === 'start' ? 'Đang chạy bot…' : 'Chạy bot'}</button> : <button className="btn btn-dark" onClick={connectZalo} disabled={busy === 'connect' || busy === 'switch-account' || isBusy}>{busy === 'connect' ? <LoaderCircle size={15} className="spin"/> : <ArrowUpRight size={16}/>} {busy === 'connect' ? 'Đang kết nối…' : bot.status === 'qr' ? (bot.lastEvent?.startsWith('Đã quét QR') ? 'Đang xác nhận QR' : 'Chờ quét QR') : bot.status === 'connecting' ? 'Đang kết nối…' : bot.status === 'error' ? 'Thử kết nối lại' : 'Kết nối Zalo'}</button>}{bot.account && ['connected', 'running'].includes(bot.status) && <button className="btn btn-switch-account" onClick={switchAccount} disabled={busy === 'switch-account' || busy === 'disconnect' || busy === 'stop'}>{busy === 'switch-account' ? <LoaderCircle size={15} className="spin"/> : <RefreshCw size={15}/>} Chuyển tài khoản</button>}</div>
            </div>
            {(bot.status === 'qr' || (bot.status === 'connecting' && bot.qr)) && <div className="qr-box"><div><div className="qr-overline">XÁC THỰC TÀI KHOẢN</div><h3>Quét mã QR bằng Zalo</h3><p>{bot.lastEvent?.startsWith('Đã quét QR') ? bot.lastEvent : bot.account ? `Đã đăng nhập bằng tài khoản ${bot.account}.` : 'Chưa đăng nhập. Mở Zalo trên điện thoại, chọn Quét mã QR để đăng nhập.'} Mã sẽ tự cập nhật khi hết hạn.</p><span className="qr-note"><ShieldCheck size={14}/>{bot.lastEvent || 'Giữ trang này mở trong khi đăng nhập.'}</span></div><div className="qr-image-frame">{bot.qr ? <img src={bot.qr} alt="Mã QR đăng nhập Zalo"/> : <LoaderCircle className="spin"/>}</div></div>}
            <div className="group-row"><div className="group-info"><div className="group-icon"><MessageCircle size={16}/></div><div><b>Nhóm nhận đơn</b><span>{bot.groupIds?.length ? `Đã chọn ${bot.groupIds.length} nhóm` : 'Chọn một hoặc nhiều nhóm Zalo'}</span></div></div><div className="group-select-wrap"><div className="group-check-list">{bot.groups?.length ? bot.groups.map((group) => <label className="group-check-option" key={group.id}><input type="checkbox" checked={bot.groupIds?.includes(group.id) || false} disabled={busy === 'group'} onChange={(event) => selectGroups(event.target.checked ? [...(bot.groupIds || []), group.id] : (bot.groupIds || []).filter((id) => id !== group.id))}/><span>{group.name}{group.memberCount ? ` · ${group.memberCount} thành viên` : ''}</span></label>) : <span className="group-list-empty">{isRunning || bot.status === 'connected' ? 'Đang tải danh sách nhóm…' : 'Kết nối Zalo để tải danh sách nhóm'}</span>}</div><button className="icon-button group-refresh" title="Tải lại nhóm" onClick={() => runAction('groups', refreshGroups, 'Đã tải danh sách nhóm.')} disabled={(!isRunning && bot.status !== 'connected') || busy === 'groups'}><RefreshCw size={15} className={busy === 'groups' ? 'spin' : ''}/></button></div></div>
            <div className="activity-row"><span className="activity-label"><span className="live-indicator"/>HOẠT ĐỘNG MỚI NHẤT</span><span className="activity-value">{bot.lastEvent || 'Chưa có hoạt động mới'}</span>{bot.groupIds?.length > 0 && <span className="group-id-tag">{bot.groupIds.length} nhóm</span>}</div>
          </section>}

          {page !== 'bot' && <section className="metrics-grid">
            <Metric icon={<ClipboardList size={17}/>} label="ĐƠN ĐÃ GHI NHẬN" value={ordersData.orders.length} detail="Dòng đặt món hôm nay" tone="orange"/>
            <Metric icon={<Salad size={17}/>} label="MÓN KHÁC NHAU" value={uniqueItemCount} detail="Các món trong đơn" tone="green"/>
            <Metric icon={<Users size={17}/>} label="TỔNG SỐ PHẦN" value={itemsTotal} detail="Phần ăn cần chuẩn bị" tone="blue"/>
          </section>}

          {page === 'dashboard' && ordersData.groups?.length > 0 && <section className="dashboard-groups-grid" aria-label="Thống kê đơn theo nhóm Zalo">{ordersData.groups.map((group) => <article className="dashboard-group-card" key={group.groupId || 'unknown'}><div><span className="group-icon"><MessageCircle size={15}/></span><b>{group.groupName}</b></div><p><strong>{group.orderCount}</strong> dòng đơn <i>·</i> <strong>{group.portionCount}</strong> phần</p></article>)}</section>}

          {page === 'dashboard' && <section className="orders-section">
            <div className="section-heading"><div><div className="section-title-row"><h2>Danh sách đơn</h2><span className="row-count">{ordersData.orders.length}</span></div><p>Chi tiết từng món đã được ghi nhận trong ngày</p></div><label className="search-box"><Search size={15}/><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Tìm người đặt hoặc món…"/><kbd>⌘ K</kbd></label></div>
            <div className="table-wrap"><table><thead><tr><th>NHÓM ZALO</th><th>NGƯỜI ĐẶT</th><th>KHOA / PHÒNG</th><th>MÓN ĐẶT</th><th>SỐ LƯỢNG</th><th>TRẠNG THÁI</th><th/></tr></thead><tbody>{visibleOrders.length ? visibleOrders.map((row, index) => <tr key={`${row.messageId}-${index}`}><td><span className="order-group-name">{row.groupName || (row.groupId ? `Nhóm ${row.groupId}` : 'Chưa xác định')}</span></td><td><div className="person-cell"><div className={`avatar avatar-${index % 4}`}>{initials(row.senderName)}</div><div><b>{row.senderName}</b><span>{row.department || 'Chưa có khoa'}</span></div></div></td><td><span className="room-value">{row.room || '—'}</span></td><td><div className="item-cell"><span className="food-icon"><Coffee size={15}/></span><b>{row.item}</b></div></td><td><span className="quantity-badge">× {row.quantity}</span></td><td><span className="recorded-status"><Check size={13}/> Đã ghi nhận</span></td><td><button className="icon-button row-delete" aria-label={`Xóa đơn ${row.item} của ${row.senderName}`} title="Xóa đơn" onClick={() => deleteOrder(row)} disabled={busy === 'delete-order'}><Trash2 size={15}/></button></td></tr>) : <tr><td colSpan="7"><div className="empty-state"><div className="empty-icon"><Utensils size={20}/></div><b>{query ? 'Không tìm thấy đơn phù hợp' : 'Chưa có đơn nào hôm nay'}</b><span>{query ? 'Thử từ khóa khác để tìm đơn.' : 'Khi thành viên đặt món đúng mẫu, đơn sẽ xuất hiện ở đây.'}</span></div></td></tr>}</tbody></table></div>
            <div className="table-footer"><span>Đang hiển thị <b>{visibleOrders.length}</b> trên <b>{ordersData.orders.length}</b> dòng đơn</span><button className="text-button" onClick={() => refreshOrders().catch((error) => setToast(error.message))}>Cập nhật danh sách <RefreshCw size={13}/></button></div>
          </section>}

          {page === 'stats' && <section className="stats-page-grid">
            <div className="stats-summary-card"><div className="stats-heading"><div><h2>Tổng hợp món theo nhóm</h2><p>Số phần của từng món trong mỗi nhóm Zalo</p></div><span className="stats-date">{ordersData.date}</span></div>{ordersData.totals.length ? <div className="food-summary-list">{ordersData.totals.slice().sort((a,b)=>a.groupName.localeCompare(b.groupName,'vi')||b.quantity-a.quantity).map((row,index)=>{const groupTotal=ordersData.groups?.find(group=>group.groupId===row.groupId)?.portionCount||itemsTotal;const percent=groupTotal?Math.round(row.quantity/groupTotal*100):0;const rowCount=ordersData.orders.filter(order=>(order.groupId||'')===(row.groupId||'')&&order.item.toLocaleLowerCase('vi')===row.item.toLocaleLowerCase('vi')).length;return <div className="food-summary-row" key={`${row.groupId}-${row.item}`}><div className="food-summary-top"><span className={`food-rank rank-${index+1}`}>{String(index+1).padStart(2,'0')}</span><div className="food-summary-name"><b>{row.item}</b><span>{row.groupName} · {rowCount} dòng đặt</span></div><strong>{row.quantity}<small> phần</small></strong></div><div className="progress-track"><span style={{width:`${percent}%`}}/></div></div>})}</div>:<div className="stats-empty"><Salad size={24}/><b>Chưa có dữ liệu món hôm nay</b><span>Đơn được ghi nhận sẽ tự động xuất hiện tại đây.</span></div>}</div>
            <div className="stats-side-column"><div className="stats-kpi-card"><span className="stats-kpi-icon"><ClipboardList size={20}/></span><span className="stats-kpi-label">TỔNG DÒNG ĐƠN</span><strong>{ordersData.orders.length}</strong><small>Đơn đã ghi nhận hôm nay</small></div><div className="stats-kpi-card stats-kpi-orange"><span className="stats-kpi-icon"><Utensils size={20}/></span><span className="stats-kpi-label">TỔNG SỐ PHẦN</span><strong>{itemsTotal}</strong><small>Tổng số lượng món cần chuẩn bị</small></div><div className="stats-note"><Sparkles size={18}/><div><b>Ghi chú tổng hợp</b><p>Mỗi lần đặt lại cùng một món trong ngày, bot cập nhật số lượng theo quy tắc reply vào đơn gốc.</p></div></div></div>
            <div className="stats-orders orders-section"><div className="section-heading"><div><div className="section-title-row"><h2>Chi tiết đơn trong ngày</h2><span className="row-count">{ordersData.orders.length}</span></div><p>Theo nhóm Zalo, khoa, phòng, người đặt và món</p></div><button className="btn btn-orange" onClick={exportExcel} disabled={busy === 'export'}><ArrowDownToLine size={17}/> Xuất Excel</button></div><div className="table-wrap"><table><thead><tr><th>NHÓM ZALO</th><th>NGƯỜI ĐẶT</th><th>KHOA / PHÒNG</th><th>MÓN</th><th>SỐ LƯỢNG</th><th>NGÀY</th><th/></tr></thead><tbody>{ordersData.orders.length?ordersData.orders.map((row,index)=><tr key={`${row.messageId}-${index}`}><td><span className="order-group-name">{row.groupName || (row.groupId ? `Nhóm ${row.groupId}` : 'Chưa xác định')}</span></td><td><div className="person-cell"><div className={`avatar avatar-${index%4}`}>{initials(row.senderName)}</div><div><b>{row.senderName}</b><span>{row.department||'Chưa có khoa'}</span></div></div></td><td>{row.room||'—'}</td><td><b>{row.item}</b></td><td><span className="quantity-badge">× {row.quantity}</span></td><td>{row.date}</td><td><button className="icon-button row-delete" aria-label={`Xóa đơn ${row.item} của ${row.senderName}`} title="Xóa đơn" onClick={() => deleteOrder(row)} disabled={busy === 'delete-order'}><Trash2 size={15}/></button></td></tr>):<tr><td colSpan="7"><div className="empty-state"><b>Chưa có đơn nào hôm nay</b></div></td></tr>}</tbody></table></div></div>
          </section>}

        </div>
      </main>
      {toast && <div className="toast"><span><Check size={15}/></span>{toast}<button onClick={() => setToast('')}><X size={14}/></button></div>}
    </div>
  );
}

function Metric({ icon, label, value, detail, tone }) {
  return <article className="metric-card"><div className="metric-top"><span className={`metric-icon tone-${tone}`}>{icon}</span><span className="metric-label">{label}</span><button className="icon-button metric-more" aria-label="Thông tin"><MoreHorizontal size={16}/></button></div><div className="metric-value">{value}</div><div className="metric-bottom"><span>{detail}</span><span className={`metric-change tone-text-${tone}`}><ArrowUpRight size={13}/>{value > 0 ? 'Hôm nay' : '—'}</span></div></article>;
}

createRoot(document.getElementById('root')).render(<React.StrictMode><App/></React.StrictMode>);
