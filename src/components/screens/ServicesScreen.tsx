import React from 'react';
import { hasCards } from '../../lib/places';
import type { ScreenProps } from '../../types';
import { List, Page, Row } from '../ui';

/** Everything the wallet can do, in one list with plain names. */
export const ServicesScreen: React.FC<ScreenProps> = ({ snapshot, onOpen }) => {
  const { open, agent } = snapshot;
  const later = (ready: boolean) => (ready ? undefined : 'Soon');
  const toPhones = open.sendOut !== false;
  return (
    <Page title="Financial services">
      <div className="space-y-8">
        <List title="Send and ask">
          <Row
            icon="north_east"
            title="Send money"
            detail={toPhones ? 'To an Anbarr ID, account or phone number' : 'To an Anbarr ID or account number'}
            onClick={() => onOpen('send')}
          />
          <Row icon="south_west" title="Ask for money" detail="With your QR code or a link" onClick={() => onOpen('receive')} />
          <Row
            icon="smartphone"
            title="To mobile money"
            detail="Orange Money or Afrimoney"
            later={later(toPhones)}
            onClick={() => onOpen('cash-out', { way: 'mobile' })}
          />
          <Row icon="account_balance" title="To a bank account" later={later(toPhones)} onClick={() => onOpen('cash-out', { way: 'bank' })} />
          <Row icon="pin" title="Pay with a code" detail="Somebody gave you a code that starts with PAY" onClick={() => onOpen('pay-request')} />
        </List>

        <List title="Bills">
          <Row icon="phone_iphone" title="Airtime" detail="Orange, Africell or QCell" later={later(open.airtime)} onClick={() => onOpen('airtime')} />
          <Row icon="bolt" title="Electricity" detail="EDSA prepaid meter" later={later(open.electricity)} onClick={() => onOpen('electricity')} />
        </List>

        <List title="Save and borrow">
          <Row icon="group" title="Osusu" detail="Save with others and take turns" onClick={() => onOpen('osusu')} />
          <Row icon="store" title="Microfinance" detail="Borrow for your business, without interest" onClick={() => onOpen('loans')} />
          <Row icon="health_and_safety" title="Insurance" later="Soon" />
        </List>

        <List title="More">
          <Row icon="handshake" title="Pay safely" detail="We hold the money until you get what you paid for" onClick={() => onOpen('pay-safely')} />
          <Row
            icon="storefront"
            title={agent?.status === 'approved' ? 'My agent desk' : 'Agents'}
            detail={agent?.status === 'approved' ? agent.shopName : 'Put cash in or take cash out near you'}
            onClick={() => onOpen('agents')}
          />
          <Row
            icon="credit_card"
            title={open.fromCard ? 'Cards' : 'Virtual cards'}
            detail={open.fromCard ? 'Your bank card, and cards to pay online' : 'One in Leones, one in dollars'}
            later={later(hasCards(snapshot))}
            onClick={() => onOpen('cards')}
          />
          <Row icon="volunteer_activism" title="Fundraisers" detail="Raise money, or give" onClick={() => onOpen('fundraisers')} />
          <Row icon="add_business" title="Take payments on your website" onClick={() => onOpen('business')} />
        </List>
      </div>
    </Page>
  );
};
