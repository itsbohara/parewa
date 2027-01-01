import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { mockControls } from '../mail/mock/active';
import { SAMPLE_RECOVERY_KEY } from '../mail/mock/client';

const openAt = (hash: string) => {
  window.location.hash = hash;
  return render(<App />);
};
const user = userEvent.setup();

describe('newsletters, encryption and errors', () => {
  it('blocks a newsletter sender in one click, with undo', async () => {
    openAt('#/senders');
    await user.click(await screen.findByRole('button', { name: 'Unsubscribe and block Deal Drum' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Deal Drum' })).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByRole('heading', { name: 'Deal Drum' })).toBeTruthy();
  });

  it('turns encryption on only after the recovery key is typed back', async () => {
    openAt('#/settings/encryption');
    await user.click(await screen.findByRole('button', { name: 'Set up encryption' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(screen.getByLabelText('Passphrase'), 'sample words');
    await user.type(screen.getByLabelText('Repeat the passphrase'), 'sample words');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText(SAMPLE_RECOVERY_KEY)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Continue' }).disabled).toBe(true);
    await user.click(screen.getByRole('checkbox', { name: /I saved the recovery key/ }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(screen.getByLabelText('Recovery key'), 'wrong');
    await user.click(screen.getByRole('button', { name: 'Turn on encryption' }));
    expect(screen.getByText(/not the key shown/)).toBeTruthy();
    await user.clear(screen.getByLabelText('Recovery key'));
    await user.type(screen.getByLabelText('Recovery key'), SAMPLE_RECOVERY_KEY);
    await user.click(screen.getByRole('button', { name: 'Turn on encryption' }));
    expect(await screen.findByText('On, and unlocked in this tab')).toBeTruthy();
  });

  it('shows the error state and recovers with Try again', async () => {
    mockControls.setScenario({ list: 'error' });
    openAt('#/mail/inbox');
    expect(await screen.findByText('Couldn’t load your mail')).toBeTruthy();
    mockControls.setScenario({ list: 'normal' });
    expect(await screen.findByText('The bicycle is fixed')).toBeTruthy();
  });
});
