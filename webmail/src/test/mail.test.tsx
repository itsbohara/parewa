import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { mockControls } from '../mail/mock/active';
import { sessionStore } from '../state/session';

const openAt = (hash: string) => {
  window.location.hash = hash;
  return render(<App />);
};
const user = userEvent.setup();

describe('reading and writing', () => {
  it('rejects a wrong password, then signs in', async () => {
    sessionStore.set({ signedIn: false, accountId: 'family' });
    mockControls.setScenario({ wrongPassword: true });
    render(<App />);
    await user.type(screen.getByLabelText('Password'), 'sample');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText(/don’t match/)).toBeTruthy();
    mockControls.setScenario({ wrongPassword: false });
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Inbox' })).toBeTruthy();
  });

  it('writes, sends and undoes, and brings the text back', async () => {
    openAt('#/mail/inbox');
    await screen.findByText('Second round of the label sketches');
    await user.keyboard('c');
    const composer = await screen.findByRole('dialog', { name: 'New message' });
    await user.click(within(composer).getByRole('button', { name: 'Send' }));
    expect(within(composer).getByText('Add at least one recipient.')).toBeTruthy();
    await user.type(within(composer).getByRole('combobox', { name: 'To' }), 'sam@okafor.example,');
    await user.type(within(composer).getByLabelText('Subject'), 'Tea on Sunday');
    await user.click(within(composer).getByRole('button', { name: 'Send' }));
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    const again = await screen.findByRole('dialog', { name: 'Tea on Sunday' });
    expect(within(again).getByText('sam@okafor.example')).toBeTruthy();
  });

  it('searches and runs commands from the palette', async () => {
    openAt('#/mail/inbox');
    await screen.findByText('Second round of the label sketches');
    await user.keyboard('/');
    await user.type(screen.getByRole('combobox', { name: 'Search mail or type a command' }), 'mountain{Enter}');
    expect(await screen.findByText('1 result')).toBeTruthy();
    expect(screen.queryByText('The bicycle is fixed')).toBeNull();
    await user.keyboard('{Control>}k{/Control}');
    await user.type(screen.getByRole('combobox', { name: 'Search mail or type a command' }), 'compose{ArrowDown}{Enter}');
    const composer = await screen.findByRole('dialog', { name: 'New message' });
    expect(within(composer).getByLabelText<HTMLSelectElement>('From').selectedOptions[0]?.textContent).toBe('Mahesh (mahesh@example.com)');
  });

  it('archives selected conversations and undoes it', async () => {
    openAt('#/mail/inbox');
    await user.click(await screen.findByRole('checkbox', { name: 'Select: Second round of the label sketches' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select: The bicycle is fixed' }));
    const bar = screen.getByRole('toolbar', { name: 'Selected conversations' });
    await user.click(within(bar).getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(screen.queryByText('The bicycle is fixed')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('The bicycle is fixed')).toBeTruthy();
  });

  it('never offers images or a reply for suspected phishing', async () => {
    openAt('#/mail/inbox/t-phish');
    expect(await screen.findByText('This message looks like phishing')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Load images' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reply' })).toBeNull();
  });
});
